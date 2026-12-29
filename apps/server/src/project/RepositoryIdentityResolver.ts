import type { RepositoryIdentity, SourceControlProviderError } from "@t3tools/contracts";
import { parseGitRemoteHost } from "@t3tools/source-control-core/shared/definition";
import { repositoryPathFromRemoteUrl } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import { isScpLikeCloneUrl, withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { canonicalRepositoryPath, canonicalScpRepositoryPath } from "@t3tools/shared/git";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import { gitVersionAtLeast } from "../vcs/GitVcsDriverCore.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

const DEFAULT_REPOSITORY_IDENTITY_CACHE_CAPACITY = 512;
// Minute-by-minute sweeps need cached hits; clone, publish and PR discovery force refresh.
const DEFAULT_POSITIVE_CACHE_TTL = Duration.minutes(15);
const DEFAULT_NEGATIVE_CACHE_TTL = Duration.minutes(1);
// Pull request reads resolve every project and tracked folder at once, and entries filled
// together expire together; uncapped, that started hundreds of Git processes in one burst.
const GIT_PROCESS_CONCURRENCY = 4;
// `rev-parse`, two bare-repository probes, `remote` and `config`.
const GIT_CHECKS_PER_FOLDER = 5;

// Git did not answer (a stalled disk or FUSE mount), so the repository is unknown, not missing.
export class RepositoryIdentityUnavailableError extends Schema.TaggedError<RepositoryIdentityUnavailableError>()(
  "RepositoryIdentityUnavailableError",
  {
    cwd: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Git did not answer while reading the repository identity.";
  }
}

export interface RepositoryIdentityResolverOptions {
  readonly cacheCapacity?: number;
  readonly refine?: (
    identity: RepositoryIdentity,
  ) => Effect.Effect<RepositoryIdentity, SourceControlProviderError>;
}

export class RepositoryIdentityResolver extends Context.Service<
  RepositoryIdentityResolver,
  {
    readonly resolve: (
      cwd: string,
      options?: { readonly refresh?: boolean },
    ) => Effect.Effect<RepositoryIdentity | null, RepositoryIdentityUnavailableError>;
  }
>()("cox/project/RepositoryIdentityResolver") {}

// Local paths such as GitButler's gb-local=. would give unrelated repos the same identity.
function isLocalRemoteUrl(url: string): boolean {
  if (/^file:/i.test(url)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return false;
  if (/^[a-z]:[\\/]/i.test(url)) return true;
  // Git treats `host:path` as scp-style only when the colon precedes any slash.
  const colonIndex = url.indexOf(":");
  const slashIndex = url.search(/[\\/]/);
  return colonIndex === -1 || (slashIndex !== -1 && slashIndex < colonIndex);
}

// `git remote -v` applies url.*.insteadOf, which can point a GitHub remote at a proxy or mirror.
// A configured URL that names a forge wins unless a shorthand rewrites to a recognized forge.
function parseConfiguredRemoteUrls(config: string, emptyClears: boolean): Map<string, string> {
  const urls = new Map<string, string>();
  for (const line of config.split("\n")) {
    const match = /^remote\.([^ ]+)\.url(?: (.*))?$/u.exec(line);
    if (!match?.[1]) continue;
    if (!match[2]) {
      if (emptyClears) urls.delete(match[1]);
    } else if (!urls.has(match[1])) {
      urls.set(match[1], match[2]);
    }
  }
  return urls;
}

const isRecognizedRemote = (url: string) =>
  (sourceControlDefinitions.recognizeRemote(url)?.kind ?? "unknown") !== "unknown";

function parseRemoteFetchUrls(
  stdout: string,
  configuredUrls: ReadonlyMap<string, string>,
): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/u)) {
    // Partial clones append the promisor filter, e.g. `(fetch) [blob:none]`.
    const match = /^([^\t]+)\t(.+) \((fetch|push)\)(?:\s+\[[^\]]+\])?$/u.exec(line);
    if (!match) continue;
    const [, remoteName = "", fetchUrl = "", direction = ""] = match;
    const configured = configuredUrls.get(remoteName);
    const remoteUrl =
      configured !== undefined &&
      isRecognizedRemote(configured) &&
      !(
        !configured.includes("://") &&
        parseGitRemoteHost(configured)?.hostname.includes(".") === false &&
        isRecognizedRemote(fetchUrl)
      )
        ? configured
        : fetchUrl;
    if (
      direction !== "fetch" ||
      remoteName.length === 0 ||
      remoteUrl.length === 0 ||
      isLocalRemoteUrl(remoteUrl)
    ) {
      continue;
    }
    // The identity names the remote, not the login used to reach it.
    remotes.set(remoteName, withoutRemoteUrlCredentials(remoteUrl));
  }
  return remotes;
}

function pickPrimaryRemote(
  remotes: ReadonlyMap<string, string>,
): { readonly remoteName: string; readonly remoteUrl: string } | null {
  for (const preferredRemoteName of ["upstream", "origin"] as const) {
    const remoteUrl = remotes.get(preferredRemoteName);
    if (remoteUrl) {
      return { remoteName: preferredRemoteName, remoteUrl };
    }
  }

  const [remoteName, remoteUrl] =
    [...remotes.entries()].toSorted(([left], [right]) => left.localeCompare(right))[0] ?? [];
  return remoteName && remoteUrl ? { remoteName, remoteUrl } : null;
}

function repositoryPathOf(canonicalKey: string, remoteUrl: string): string {
  const [host = "", ...segments] = canonicalKey.split("/");
  const canonicalPath = segments.join("/");
  const displayPath = repositoryPathFromRemoteUrl(remoteUrl);
  if (displayPath === null) return canonicalPath;
  const scp = isScpLikeCloneUrl(remoteUrl);
  const expected = canonicalRepositoryPath(canonicalPath);
  // A host that names repositories literally keeps the `.git` the display path drops.
  return (
    [displayPath, `${displayPath}.git`].find(
      (path) =>
        (scp ? canonicalScpRepositoryPath(host, path) : canonicalRepositoryPath(path)) === expected,
    ) ?? canonicalPath
  );
}

function buildRepositoryOrigin(
  originUrl: string | undefined,
  canonicalKey: string,
): RepositoryIdentity["origin"] {
  if (!originUrl) return undefined;
  const originKey = sourceControlDefinitions.repositoryKeyFromRemote(originUrl);
  if (originKey === canonicalKey) return undefined;
  const displayName = repositoryPathOf(originKey, originUrl);
  return { canonicalKey: originKey, remoteUrl: originUrl, ...(displayName ? { displayName } : {}) };
}

function buildRepositoryIdentity(input: {
  readonly remoteName: string;
  readonly remoteUrl: string;
  readonly originUrl: string | undefined;
  readonly rootPath: string;
}): RepositoryIdentity {
  const canonicalKey = sourceControlDefinitions.repositoryKeyFromRemote(input.remoteUrl);
  const sourceControlProvider = sourceControlDefinitions.recognizeRemote(input.remoteUrl);
  const repositoryPath = repositoryPathOf(canonicalKey, input.remoteUrl);
  const repositoryPathSegments = repositoryPath.split("/").filter((segment) => segment.length > 0);
  const [owner] = repositoryPathSegments;
  const repositoryName = repositoryPathSegments.at(-1);
  const origin = buildRepositoryOrigin(input.originUrl, canonicalKey);

  return {
    canonicalKey,
    locator: {
      source: "git-remote",
      remoteName: input.remoteName,
      remoteUrl: input.remoteUrl,
    },
    rootPath: input.rootPath,
    ...(repositoryPath ? { displayName: repositoryPath } : {}),
    ...(sourceControlProvider ? { provider: sourceControlProvider.kind } : {}),
    ...(owner ? { owner } : {}),
    ...(repositoryName ? { name: repositoryName } : {}),
    ...(origin ? { origin } : {}),
  };
}

class RepositoryIdentityCacheKey extends Data.Class<{
  readonly rootPath: string;
  readonly isBare: boolean;
}> {}

const gitEnv = (platform: NodeJS.Platform): NodeJS.ProcessEnv => ({
  ...unsetInheritedRepositoryEnv(process.env, platform),
  ...explicitBareRepositoryEnv(process.env, platform),
});

const runGitProbe = (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  input: ProcessRunner.ProcessRunInput,
) =>
  processRunner.run({ ...input, timeoutBehavior: "timedOutResult" }).pipe(
    Effect.mapError((cause) => new RepositoryIdentityUnavailableError({ cwd, cause })),
    Effect.filterOrFail(
      (result) => !result.timedOut,
      () => new RepositoryIdentityUnavailableError({ cwd }),
    ),
  );

// Git finds a worktree by its .git entry and, before 2.38, any Git directory by its HEAD, here or in
// a parent. Reading a link fails with NotFound only when there is no entry at all, so a dangling
// symlink counts as one. Every other outcome leaves the answer to Git.
const hasNoGitDirectory = Effect.fn("RepositoryIdentityResolver.hasNoGitDirectory")(
  function* (cwd: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let folder = yield* fileSystem.realPath(cwd);
    while (true) {
      for (const entry of [".git", "HEAD"]) {
        const isMissing = yield* fileSystem.readLink(path.join(folder, entry)).pipe(
          Effect.as(false),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(true)),
        );
        if (!isMissing) return false;
      }
      const parent = path.dirname(folder);
      if (parent === folder) return true;
      folder = parent;
    }
  },
  Effect.orElseSucceed(() => false),
);

const resolveRepositoryIdentityCacheKey = Effect.fn("RepositoryIdentityResolver.resolveCacheKey")(
  function* (cwd: string, hadNoRepository: boolean) {
    const processRunner = yield* ProcessRunner.ProcessRunner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const env = gitEnv(yield* HostProcess.Platform);

    // `git -C` cannot enter a missing folder or a file, so every probe below would fail.
    const isFolder = yield* fileSystem.stat(cwd).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
      Effect.orElseSucceed(() => true),
    );
    if (!isFolder) return null;

    // Starting Git in a plain folder can take seconds on macOS. Only a folder Git already found
    // nothing in pays for this walk.
    if (hadNoRepository && (yield* hasNoGitDirectory(cwd))) return null;

    // git is always a real executable; cmd shell mode would split spaced paths on re-tokenization.
    const topLevelResult = yield* runGitProbe(processRunner, cwd, {
      command: "git",
      args: ["-C", cwd, "rev-parse", "--show-toplevel"],
      env,
    });
    if (topLevelResult.code === 0) {
      const rootPath = topLevelResult.stdout.trim();
      return rootPath.length > 0
        ? new RepositoryIdentityCacheKey({ rootPath, isBare: false })
        : null;
    }

    // Explicit Git directories preserve safe.bareRepository=explicit for both layouts.
    for (const [gitDir, entry] of [
      [".", "HEAD"],
      [".git", ".git"],
    ] as const) {
      // An explicit --git-dir fails unless the folder has this entry; a symlink counts even
      // when its target is missing, as git reads a symlinked HEAD's target text.
      const target = path.join(cwd, entry);
      const hasEntry = yield* fileSystem.exists(target).pipe(
        Effect.flatMap((exists) =>
          exists
            ? Effect.succeed(true)
            : fileSystem.readLink(target).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              ),
        ),
        Effect.orElseSucceed(() => true),
      );
      if (!hasEntry) continue;
      const bareResult = yield* runGitProbe(processRunner, cwd, {
        command: "git",
        args: [
          "-C",
          cwd,
          `--git-dir=${gitDir}`,
          "rev-parse",
          "--is-bare-repository",
          "--absolute-git-dir",
        ],
        env,
      });
      if (bareResult.code !== 0) continue;

      const [isBare, rootPath = ""] = bareResult.stdout.split("\n").map((line) => line.trim());
      // A checkout's .git directory contains remotes but is not a project root.
      return isBare === "true" && rootPath.length > 0
        ? new RepositoryIdentityCacheKey({ rootPath, isBare: true })
        : null;
    }
    return null;
  },
);

const resolveRepositoryIdentityFromCacheKey = Effect.fn(
  "RepositoryIdentityResolver.resolveFromCacheKey",
)(function* (
  cacheKey: RepositoryIdentityCacheKey,
): Effect.fn.Return<
  RepositoryIdentity | null,
  RepositoryIdentityUnavailableError,
  ProcessRunner.ProcessRunner
> {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const env = gitEnv(yield* HostProcess.Platform);
  const gitInput = (args: ReadonlyArray<string>) => ({
    command: "git",
    args: ["-C", cacheKey.rootPath, ...(cacheKey.isBare ? ["--git-dir=."] : []), ...args],
    env,
  });
  const run = (args: ReadonlyArray<string>) =>
    processRunner.run({ ...gitInput(args), timeoutBehavior: "timedOutResult" }).pipe(Effect.option);
  const [remoteResult, config] = yield* Effect.all(
    [
      runGitProbe(processRunner, cacheKey.rootPath, gitInput(["remote", "-v"])),
      run(["config", "--get-regexp", "^remote\\..*\\.url$"]),
    ],
    { concurrency: 2 },
  );
  if (remoteResult.code !== 0) return null;
  const resolvedConfig =
    config._tag === "Some" && config.value.code === 0 ? config.value.stdout : "";
  const version = resolvedConfig.split("\n").some((line) => /^remote\.[^ ]+\.url ?$/u.test(line))
    ? yield* run(["version"])
    : Option.none();
  const emptyClears = version._tag === "Some" && gitVersionAtLeast(version.value.stdout, 46);
  const remotes = parseRemoteFetchUrls(
    remoteResult.stdout,
    parseConfiguredRemoteUrls(resolvedConfig, emptyClears),
  );
  const remote = pickPrimaryRemote(remotes);
  return remote
    ? buildRepositoryIdentity({
        ...remote,
        originUrl: remotes.get("origin"),
        rootPath: cacheKey.rootPath,
      })
    : null;
});

export const make = Effect.fn("RepositoryIdentityResolver.make")(function* (
  options: RepositoryIdentityResolverOptions = {},
) {
  const unboundedRunner = yield* ProcessRunner.ProcessRunner;
  const gitProcesses = yield* Semaphore.make(GIT_PROCESS_CONCURRENCY);
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cacheCapacity = options.cacheCapacity ?? DEFAULT_REPOSITORY_IDENTITY_CACHE_CAPACITY;
  const refine = options.refine ?? Effect.succeed;
  const gitSemaphores = yield* Cache.make({
    capacity: cacheCapacity * GIT_CHECKS_PER_FOLDER,
    lookup: (_command: string) => Semaphore.make(1),
  });
  const processRunner = ProcessRunner.ProcessRunner.of({
    run: Effect.fnUntraced(function* (input) {
      if (input.command !== "git") return yield* unboundedRunner.run(input);
      const pollSemaphore = yield* Cache.get(gitSemaphores, input.args.join("\0"));
      return yield* unboundedRunner.run({ ...input, pollSemaphore });
    }, gitProcesses.withPermits(1)),
  });
  const timeToLive = (exit: Exit.Exit<unknown, unknown>) =>
    Exit.match(exit, {
      onSuccess: (value) =>
        value === null ? DEFAULT_NEGATIVE_CACHE_TTL : DEFAULT_POSITIVE_CACHE_TTL,
      onFailure: () => Duration.zero,
    });

  // Outlives the short TTL of a miss, so the next lookup knows Git found nothing here.
  const foldersWithoutRepository = yield* Cache.make({
    capacity: cacheCapacity,
    lookup: (_cwd: string) => Effect.succeed(true),
  });
  const repositoryRootCache = yield* Cache.makeWith<
    string,
    RepositoryIdentityCacheKey | null,
    RepositoryIdentityUnavailableError
  >(
    (cwd) =>
      Cache.has(foldersWithoutRepository, cwd).pipe(
        Effect.flatMap((hadNoRepository) =>
          resolveRepositoryIdentityCacheKey(cwd, hadNoRepository),
        ),
        Effect.tap((cacheKey) =>
          cacheKey === null
            ? Cache.set(foldersWithoutRepository, cwd, true)
            : Cache.invalidate(foldersWithoutRepository, cwd),
        ),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    { capacity: cacheCapacity, timeToLive },
  );

  const repositoryIdentityCache = yield* Cache.makeWith<
    RepositoryIdentityCacheKey,
    RepositoryIdentity | null,
    RepositoryIdentityUnavailableError
  >(
    (cacheKey) =>
      resolveRepositoryIdentityFromCacheKey(cacheKey).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
        Effect.filterOrElse(
          (identity): identity is null => identity === null,
          (identity) => refine(identity).pipe(Effect.orElseSucceed(() => identity)),
        ),
      ),
    { capacity: cacheCapacity, timeToLive },
  );

  const resolve: RepositoryIdentityResolver["Service"]["resolve"] = Effect.fnUntraced(
    function* (cwd, options) {
      if (options?.refresh) yield* Cache.invalidate(repositoryRootCache, cwd);
      const cacheKey = yield* Cache.get(repositoryRootCache, cwd);
      if (cacheKey === null) return null;
      if (options?.refresh) yield* Cache.invalidate(repositoryIdentityCache, cacheKey);
      return yield* Cache.get(repositoryIdentityCache, cacheKey);
    },
  );

  return RepositoryIdentityResolver.of({ resolve });
});

export const layer = Layer.effect(RepositoryIdentityResolver, make()).pipe(
  Layer.provide(ProcessRunner.layer),
);
