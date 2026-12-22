// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest.
import {
  ProviderDriverKind,
  type ProviderInstallState,
  type ServerProviderCompatibilityAdvisory,
} from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import { providerArchiveTarCommand } from "@t3tools/shared/providerArchive";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "node:crypto";
import * as ServerConfig from "../config.ts";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as ModelManifest from "./ModelManifest.ts";
import { findCodexNpmRelease, type CodexNpmRelease } from "./CodexNpmRelease.ts";
import { prepareCodexNpmLayout } from "./CodexNpmLayout.ts";
import {
  isLauncherExecutable,
  localBinaryFingerprint,
  makeLocalBinaryProbeCache,
} from "./localBinaryProbe.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";

const DRIVER = ProviderDriverKind.make("codex");
const STAGING_STALE_AFTER_MS = 24 * 60 * 60_000;
const Version = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u));
const ActiveRelease = Schema.Struct({ version: Version });
const InstalledRelease = Schema.Struct({
  version: Version,
  target: Schema.String,
  sha256: Schema.String,
  npmIntegrity: Schema.optional(Schema.String),
});
const PackageManifest = Schema.Struct({
  layoutVersion: Schema.Literal(1),
  version: Version,
  target: Schema.String,
  entrypoint: Schema.String,
});
const decodeNpmCodexPackage = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ name: Schema.Literal("@openai/codex"), version: Schema.String }),
  ),
);
const decodeVersion = Schema.decodeUnknownEffect(Version);
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));
const encodeActive = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
export interface CodexReleaseAsset {
  readonly source: "github";
  readonly version: string;
  readonly target: string;
  readonly url: string;
  readonly sha256: string;
  readonly archiveBytes: number;
}
type Release = CodexReleaseAsset | CodexNpmRelease;
const CODEX_RELEASES_URL = "https://api.github.com/repos/openai/codex/releases?per_page=30";
const RELEASE_TTL = 15 * 60_000;
const MAX_NPM_BYTES = 512 * 1024 * 1024;
const GitHubErrorBody = Schema.Struct({ message: Schema.String });
const RELEASE_DOWNLOADS = "https://github.com/openai/codex/releases/download";
const RELEASE_TARGETS: Readonly<Record<string, string>> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "linux-x64": "x86_64-unknown-linux-musl",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "win32-x64": "x86_64-pc-windows-msvc",
};
const GitHubReleases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    prerelease: Schema.Boolean,
    assets: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        size: Schema.Number,
        digest: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);
export class CodexInstallationError extends Schema.TaggedError<CodexInstallationError>()(
  "CodexInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}
const isInstallationError = Schema.is(CodexInstallationError);
const installationError = (operation: string, detail: string, cause?: unknown) =>
  new CodexInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });
const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);
export interface CodexExecutable {
  readonly executablePath: string;
  readonly source: "managed" | "local";
  readonly version: string;
  readonly managedVersionDirectory: string | null;
}
interface CodexInstallationService {
  readonly managedDirectory: string;
  readonly resolve: () => Effect.Effect<CodexExecutable, CodexInstallationError>;
  readonly acquire: () => Effect.Effect<CodexExecutable, CodexInstallationError, Scope.Scope>;
  readonly compatibility: (
    version: string,
  ) => Effect.Effect<ServerProviderCompatibilityAdvisory | undefined>;
  readonly latestVersion: Effect.Effect<string | null>;
  readonly start: Effect.Effect<ProviderInstallState, CodexInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, CodexInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, CodexInstallationError>;
}
export class CodexInstallation extends Context.Service<
  CodexInstallation,
  CodexInstallationService
>()("cox/provider/CodexInstallation") {
  static readonly layer = Layer.effect(
    CodexInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeCodexInstallation({ baseDir: config.baseDir });
    }),
  );
}
export interface CodexInstallationOptions {
  readonly baseDir: string;
  readonly validate?: (
    executable: CodexExecutable,
    expectedVersion: string,
  ) => Effect.Effect<void, CodexInstallationError, Scope.Scope>;
}
const isRunning = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);
export const makeCodexInstallation = Effect.fn("makeCodexInstallation")(function* (
  options: CodexInstallationOptions,
) {
  const manifestService = yield* ModelManifest.ModelManifest;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const appImageFreeEnv = stripAppImageRuntimeEnv(environment);
  const spawnEnv = appImageFreeEnv === environment ? {} : { env: appImageFreeEnv, extendEnv: true };
  const arch = yield* HostProcess.Architecture;
  const target = RELEASE_TARGETS[`${platform}-${arch}`] ?? null;
  const managedDirectory = path.join(options.baseDir, "tools", "codex");
  const activePath = path.join(managedDirectory, "active.json");
  const currentPath = path.join(managedDirectory, "current");
  const localProbePath = path.join(options.baseDir, "caches", "codex-local-probe.json");
  const executableName = platform === "win32" ? "codex.exe" : "codex";
  const gate = yield* Semaphore.make(1);
  let leases = 0;
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    executablePath: null,
    canRemove: false,
    message: null,
  });
  const readRecord = Effect.fn("CodexInstallation.readRecord")(function* <A>(
    file: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 8192)
      return yield* installationError(
        "resolve",
        "The managed Codex installation record is invalid. Reinstall Codex.",
      );
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
      yield* fs.readFileString(file),
    );
  });
  const fromDirectory = Effect.fn("CodexInstallation.fromDirectory")(function* (
    directory: string,
    version: string,
    target: string,
  ) {
    const manifest = yield* readRecord(path.join(directory, "codex-package.json"), PackageManifest);
    if (
      manifest.version !== version ||
      manifest.target !== target ||
      manifest.entrypoint !== `bin/${executableName}`
    )
      return yield* installationError(
        "verify",
        "The downloaded Codex package does not match the expected release.",
      );
    for (const name of [
      `bin/${executableName}`,
      `bin/codex-code-mode-host${platform === "win32" ? ".exe" : ""}`,
      `codex-path/rg${platform === "win32" ? ".exe" : ""}`,
    ]) {
      const info = yield* fs.stat(path.join(directory, name));
      if (
        info.type !== "File" ||
        Number(info.size) === 0 ||
        (platform !== "win32" && (info.mode & 0o111) === 0)
      )
        return yield* installationError(
          "verify",
          "The managed Codex package is incomplete. Reinstall Codex.",
        );
    }
    return {
      executablePath: path.join(directory, "bin", executableName),
      source: "managed",
      version,
      managedVersionDirectory: directory,
    } satisfies CodexExecutable;
  });
  const completedRelease = Effect.fn("CodexInstallation.completedRelease")(function* (
    version: string,
  ) {
    yield* decodeVersion(version);
    const directory = path.join(managedDirectory, version);
    const record = yield* readRecord(
      path.join(directory, ".install-complete.json"),
      InstalledRelease,
    );
    if (record.version !== version)
      return yield* installationError(
        "resolve",
        "The managed Codex installation record has the wrong version.",
      );
    return yield* fromDirectory(directory, version, record.target);
  });
  const syncCurrentLink = (version: string) =>
    platform === "win32"
      ? Effect.void
      : Effect.gen(function* () {
          const temporary = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: ".active-",
          });
          const link = path.join(temporary, "current");
          yield* fs.symlink(version, link);
          yield* fs.rename(link, currentPath);
        }).pipe(Effect.scoped, Effect.ignore);
  const compatibility = Effect.fn("CodexInstallation.compatibility")(function* (version: string) {
    const manifest = yield* manifestService.current;
    return (
      resolveProviderCompatibility(manifest.compatibility, DRIVER, version) ??
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        DRIVER,
        version,
      )
    );
  });
  let limitedUntil = 0;
  let firstPage:
    | { etag: string; releases: typeof GitHubReleases.Type; hasNext: boolean }
    | undefined;
  const limitedError = () =>
    installationError(
      "release",
      `GitHub is rate-limiting Codex release checks. Retry after ${DateTime.formatIso(DateTime.makeUnsafe(limitedUntil))}.`,
    );
  const githubRelease = Effect.fn("CodexInstallation.githubRelease")(
    function* (packageTarget: string) {
      if ((yield* Clock.currentTimeMillis) < limitedUntil) return yield* limitedError();
      const name = `codex-package-${packageTarget}.tar.gz`;
      for (let page = 1; ; page++) {
        const { releases, hasNext } = yield* Effect.gen(function* () {
          const response = yield* http.execute(
            HttpClientRequest.get(`${CODEX_RELEASES_URL}&page=${page}`).pipe(
              HttpClientRequest.setHeaders({
                accept: "application/vnd.github+json",
                "user-agent": "cox",
                "x-github-api-version": "2022-11-28",
                ...(page === 1 && firstPage ? { "if-none-match": firstPage.etag } : {}),
              }),
            ),
          );
          if (response.status === 304 && page === 1 && firstPage) return firstPage;
          if (response.status === 403 || response.status === 429) {
            const limited =
              response.status === 429 ||
              response.headers["x-ratelimit-remaining"] === "0" ||
              response.headers["retry-after"] !== undefined ||
              (yield* HttpClientResponse.schemaBodyJson(GitHubErrorBody)(response).pipe(
                Effect.map(({ message }) => /rate limit/i.test(message)),
                Effect.orElseSucceed(() => false),
              ));
            if (limited) {
              const now = yield* Clock.currentTimeMillis;
              const retry = response.headers["retry-after"];
              const until =
                retry && /^\d+$/u.test(retry)
                  ? now + Number(retry) * 1000
                  : retry
                    ? Option.match(DateTime.make(retry), {
                        onSome: DateTime.toEpochMillis,
                        onNone: () => 0,
                      })
                    : Number(response.headers["x-ratelimit-reset"]) * 1000;
              limitedUntil =
                Number.isSafeInteger(until) && until > now
                  ? Math.min(until, now + 86400000)
                  : now + 60_000;
              return yield* limitedError();
            }
          }
          if (response.status < 200 || response.status >= 300)
            return yield* installationError(
              "release",
              `GitHub returned HTTP ${response.status} while checking Codex releases. Try again later.`,
            );
          const result = {
            releases: yield* HttpClientResponse.schemaBodyJson(GitHubReleases)(response),
            hasNext: /(?:^|,)\s*<[^>]+>;\s*rel="next"/u.test(response.headers.link ?? ""),
          };
          const etag = response.headers.etag;
          if (page === 1) firstPage = etag ? { ...result, etag } : undefined;
          return result;
        }).pipe(Effect.timeout("10 seconds"));
        let latest: CodexReleaseAsset | null = null;
        for (const release of releases) {
          const version = /^rust-v(\d+\.\d+\.\d+)$/u.exec(release.tag_name)?.[1];
          if (!version || release.draft || release.prerelease) continue;
          if (latest && compareSemverVersions(version, latest.version) <= 0) continue;
          const asset = release.assets.find((entry) => entry.name === name);
          const sha256 = /^sha256:([0-9a-f]{64})$/u.exec(asset?.digest ?? "")?.[1];
          if (!asset || !sha256 || !Number.isSafeInteger(asset.size) || asset.size <= 0) continue;
          if ((yield* compatibility(version))?.status !== "supported") continue;
          latest = {
            source: "github",
            version,
            target: packageTarget,
            url: `${RELEASE_DOWNLOADS}/${release.tag_name}/${name}`,
            sha256,
            archiveBytes: asset.size,
          };
        }
        if (latest || !hasNext) return latest;
      }
    },
    Effect.mapError(
      wrapFailure(
        "release",
        "Could not check the latest official Codex release. Check your internet connection, then try again.",
      ),
    ),
  );
  const npmRelease = (packageTarget: string, version?: string) =>
    findCodexNpmRelease({
      http,
      environment,
      platform,
      arch,
      target: packageTarget,
      ...(version ? { version } : {}),
      supported: (candidate) =>
        compatibility(candidate).pipe(Effect.map((value) => value?.status === "supported")),
    }).pipe(
      Effect.mapError((error) => installationError("release", `npm Registry: ${error.message}`)),
    );
  const fallback = Effect.fn("CodexInstallation.fallback")(function* (
    packageTarget: string,
    failure: CodexInstallationError,
    version?: string,
  ) {
    yield* SubscriptionRef.update(state, (value) =>
      value.phase === "downloading"
        ? {
            ...value,
            message: "GitHub is unavailable. Checking the npm Registry for Codex.",
          }
        : value,
    );
    const alternate = yield* npmRelease(packageTarget, version).pipe(
      Effect.mapError((error) =>
        installationError(failure.operation, `${failure.detail} ${error.detail}`),
      ),
    );
    if (!alternate)
      return yield* installationError(
        failure.operation,
        `${failure.detail} npm Registry: no compatible Codex package found.`,
      );
    return alternate;
  });
  const lookupGate = yield* Semaphore.make(1);
  const source = environment.COX_CODEX_UPDATE_SOURCE?.trim().toLowerCase() || "auto";
  let cached: { release: Release; expires: number } | undefined;
  const latestRelease = (packageTarget: string) =>
    lookupGate
      .withPermit(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (
            cached &&
            cached.expires > now &&
            (yield* compatibility(cached.release.version))?.status === "supported"
          )
            return cached.release;
          if (!["auto", "github", "npm"].includes(source))
            return yield* installationError(
              "release",
              "COX_CODEX_UPDATE_SOURCE must be auto, github or npm.",
            );
          const release =
            source === "npm"
              ? yield* npmRelease(packageTarget)
              : yield* githubRelease(packageTarget).pipe(
                  Effect.catch((error) =>
                    source === "github" ? Effect.fail(error) : fallback(packageTarget, error),
                  ),
                );
          if (release) cached = { release, expires: now + RELEASE_TTL };
          return release;
        }),
      )
      .pipe(
        Effect.tap((release) =>
          SubscriptionRef.update(state, (current) => {
            if (isRunning(current)) return current;
            const { releaseSource: _source, ...rest } = current;
            return {
              ...rest,
              releaseCheckError: null,
              ...(release ? { releaseSource: release.source } : {}),
            };
          }),
        ),
        Effect.tapError((error) =>
          SubscriptionRef.update(state, (current) => {
            const { releaseSource: _source, ...rest } = current;
            return isRunning(current) ? current : { ...rest, releaseCheckError: error.detail };
          }),
        ),
      );
  const resolveManaged = Effect.fn("CodexInstallation.resolveManaged")(
    function* () {
      const active = yield* readRecord(activePath, ActiveRelease);
      const executable = yield* completedRelease(active.version);
      const advisory = yield* compatibility(executable.version);
      if (advisory?.status !== "supported")
        return yield* installationError(
          "resolve",
          advisory?.message ?? "Update the managed Codex installation to continue.",
        );
      return executable;
    },
    Effect.mapError(
      wrapFailure("resolve", "Codex is not installed in Cox. Install it to continue."),
    ),
  );
  const acquire = Effect.fn("CodexInstallation.acquire")(function* () {
    return yield* Effect.acquireRelease(
      gate.withPermit(
        resolve().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              leases += 1;
            }),
          ),
        ),
      ),
      () =>
        Effect.sync(() => {
          leases -= 1;
        }),
    );
  });
  const runCommand = Effect.fn("CodexInstallation.runCommand")(function* (
    command: string,
    args: ReadonlyArray<string>,
  ) {
    const resolved = yield* resolveSpawnCommand(command, args).pipe(
      Effect.provideService(HostProcess.Platform, platform),
    );
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, { ...spawnEnv, shell: resolved.shell }),
    );
    const [output, , exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.runDrain),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0)
      return yield* installationError(
        "verify",
        "Could not unpack or start the downloaded Codex package.",
      );
    return output;
  }, Effect.scoped);
  // Native Codex needs its adjacent host; launchers resolve their own payloads.
  const localKind = Effect.fn("CodexInstallation.localKind")(
    function* (realExecutablePath: string) {
      if (yield* isLauncherExecutable({ realExecutablePath, platform, fs, path })) {
        return "launcher";
      }
      const info = yield* fs.stat(
        path.join(
          path.dirname(realExecutablePath),
          `codex-code-mode-host${platform === "win32" ? ".exe" : ""}`,
        ),
      );
      return info.type === "File" &&
        Number(info.size) > 0 &&
        (platform === "win32" || (info.mode & 0o111) !== 0)
        ? "native"
        : null;
    },
    Effect.orElseSucceed(() => null),
  );
  // npm's shim (Windows) or bin symlink (POSIX) stays the same across upgrades; its package does not.
  const npmCodexVersion = Effect.fn("CodexInstallation.npmCodexVersion")(function* (
    executablePath: string,
    realExecutablePath: string,
  ) {
    for (const manifest of [
      path.join(path.dirname(executablePath), "node_modules", "@openai", "codex", "package.json"),
      path.join(path.dirname(realExecutablePath), "..", "package.json"),
    ]) {
      const pkg = yield* fs
        .readFileString(manifest)
        .pipe(Effect.flatMap(decodeNpmCodexPackage), Effect.option);
      if (Option.isSome(pkg)) return pkg.value.version;
    }
    return null;
  });
  // A failed or timed-out check can be temporary, so it is retried instead of cached until restart.
  const localProbeCache = makeLocalBinaryProbeCache({
    probePath: localProbePath,
    fs,
    path,
    shouldRetry: (version) => version === null,
  });
  const resolveLocal = Effect.fn("CodexInstallation.resolveLocal")(
    function* () {
      const executablePath = yield* resolveCommandPath("codex", { env: environment }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      if (executablePath === null) return null;
      // Keep launcher symlinks intact: version-manager shims dispatch by their invoked name.
      const realExecutablePath = yield* fs.realPath(executablePath);
      const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
      if (
        realExecutablePath.startsWith(
          `${Option.getOrElse(realManaged, () => managedDirectory)}${path.sep}`,
        )
      )
        return null;
      const kind = yield* localKind(realExecutablePath);
      if (kind === null) return null;
      // A launcher's own file cannot show a Codex switch, so only a native binary or npm's package persists.
      const npmVersion =
        kind === "launcher" ? yield* npmCodexVersion(executablePath, realExecutablePath) : null;
      const persists = kind === "native" || npmVersion !== null;
      const info = yield* fs.stat(executablePath);
      const fingerprint = localBinaryFingerprint({ realExecutablePath, info, extra: npmVersion });
      const version = yield* localProbeCache.probe({
        executablePath,
        fingerprint,
        persists,
        run: Effect.gen(function* () {
          const output = yield* runCommand(executablePath, ["--version"]);
          const parsed = /^codex-cli (\d+\.\d+\.\d+)$/u.exec(output.trim())?.[1];
          if (!parsed) return null;
          yield* runCommand(executablePath, ["app-server", "--help"]);
          return parsed;
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.orElseSucceed(() => null),
        ),
      });
      if (!version) return null;
      const advisory = yield* compatibility(version);
      return advisory?.status === "supported"
        ? ({
            executablePath,
            source: "local",
            version,
            managedVersionDirectory: null,
          } satisfies CodexExecutable)
        : null;
    },
    Effect.orElseSucceed(() => null),
  );
  const resolve = Effect.fn("CodexInstallation.resolve")(function* () {
    const local = yield* resolveLocal();
    return local ?? (yield* resolveManaged());
  });
  const reuseLocal = Effect.fn("CodexInstallation.reuseLocal")(function* () {
    const local = yield* resolveLocal();
    if (!local) return false;
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          phase: "succeeded",
          source: "local",
          operationId: null,
          installedVersion: local.version,
          executablePath: local.executablePath,
          downloadedBytes: 0,
          totalBytes: null,
          message: null,
        }) satisfies ProviderInstallState,
    );
    return true;
  });
  const validate =
    options.validate ??
    Effect.fn("CodexInstallation.validate")(
      function* (executable: CodexExecutable, version: string) {
        const output = yield* runCommand(executable.executablePath, ["--version"]);
        if (output.trim() !== `codex-cli ${version}`)
          return yield* installationError(
            "verify",
            "The downloaded Codex executable has the wrong version.",
          );
      },
      Effect.mapError(wrapFailure("verify", "The downloaded Codex runtime could not start.")),
    );
  const validateRelease = (executable: CodexExecutable, version: string) =>
    validate(executable, version).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "90 seconds",
        orElse: () =>
          Effect.fail(installationError("verify", "Codex version verification timed out.")),
      }),
    );
  const install = Effect.fn("CodexInstallation.install")(
    function* (release: Release) {
      yield* decodeVersion(release.version);
      yield* SubscriptionRef.update(state, (value) => ({
        ...value,
        downloadedBytes: 0,
        totalBytes: release.archiveBytes,
        version: release.version,
        releaseSource: release.source,
        releaseCheckError: null,
        message:
          release.source === "npm"
            ? "Downloading Codex from the npm Registry."
            : "Downloading Codex.",
      }));
      yield* fs.makeDirectory(managedDirectory, { recursive: true });
      yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      const destination = path.join(managedDirectory, release.version);
      const activate = Effect.fn("CodexInstallation.activate")(
        function* () {
          const executable = yield* completedRelease(release.version);
          const temporary = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: ".active-",
          });
          const pointer = path.join(temporary, "active.json");
          yield* fs.writeFileString(pointer, yield* encodeActive({ version: release.version }), {
            mode: 0o600,
            flag: "wx",
          });
          yield* fs.rename(pointer, activePath);
          yield* syncCurrentLink(release.version);
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                phase: "succeeded",
                source: "managed",
                installedVersion: release.version,
                executablePath: executable.executablePath,
                message: null,
              }) satisfies ProviderInstallState,
          );
        },
        Effect.scoped,
        Effect.uninterruptible,
      );
      if (yield* fs.exists(destination)) {
        const existing = yield* completedRelease(release.version);
        const record = yield* readRecord(
          path.join(destination, ".install-complete.json"),
          InstalledRelease,
        );
        if (
          record.target !== release.target ||
          (release.source === "github" &&
            !record.npmIntegrity &&
            record.sha256 !== release.sha256) ||
          (release.source === "npm" &&
            record.npmIntegrity !== undefined &&
            record.npmIntegrity !== release.integrity)
        )
          return yield* installationError(
            "verify",
            "The existing managed Codex release differs from the official package. Remove it and reinstall.",
          );
        yield* validateRelease(existing, release.version);
        yield* activate();
        return;
      }
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: managedDirectory,
        prefix: ".install-",
      });
      const archivePath = path.join(staging, "download.tar.gz");
      const runtime = path.join(staging, "runtime");
      yield* fs.makeDirectory(runtime);
      const hash = NodeCrypto.createHash("sha256");
      const sri = release.source === "npm" ? NodeCrypto.createHash("sha512") : null;
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      const request = http.execute(HttpClientRequest.get(release.url));
      const response = yield* (
        release.source === "npm"
          ? request.pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }))
          : request
      ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.timeout("30 seconds"));
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.gen(function* () {
            downloadedBytes += chunk.byteLength;
            if (downloadedBytes > (release.archiveBytes ?? MAX_NPM_BYTES))
              return yield* installationError(
                "download",
                "The Codex download exceeded the expected release size.",
              );
            hash.update(chunk);
            sri?.update(chunk);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt >= 250 || downloadedBytes === release.archiveBytes) {
              lastProgressAt = now;
              yield* SubscriptionRef.update(state, (current) => ({ ...current, downloadedBytes }));
            }
          }),
        ),
        Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
        Effect.timeout("45 minutes"),
      );
      const sha256 = hash.digest("hex");
      if (release.source === "npm" && `sha512-${sri?.digest("base64")}` !== release.integrity)
        return yield* installationError(
          "verify",
          "The Codex npm package failed its SHA-512 integrity check. Nothing was installed.",
        );
      if (
        release.source === "github" &&
        (downloadedBytes !== release.archiveBytes || sha256 !== release.sha256)
      )
        return yield* installationError(
          "download",
          "The Codex download failed its size or SHA-256 check. Nothing was installed.",
        );
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "extracting",
            downloadedBytes,
            totalBytes: downloadedBytes,
            message: "Extracting Codex.",
          }) satisfies ProviderInstallState,
      );
      // Bare `tar` on Windows can resolve to Git's MSYS tar, which reads `C:\...` as a remote host.
      const tarCommand = providerArchiveTarCommand(platform, environment);
      const entries = (yield* runCommand(tarCommand, ["-tzf", archivePath])).trim().split(/\r?\n/u);
      const types = (yield* runCommand(tarCommand, ["-tvzf", archivePath])).trim().split(/\r?\n/u);
      if (
        entries.length > 10000 ||
        entries.length !== types.length ||
        types.some((line) => !["-", "d"].includes(line[0] ?? "")) ||
        entries.some((entry) => {
          const parts = entry.replace(/\/$/u, "").split("/");
          return (
            !entry ||
            entry.includes("\\") ||
            entry.startsWith("/") ||
            parts.some((part) => part === ".." || part === "." || part === "" || part.includes(":"))
          );
        })
      )
        return yield* installationError("extract", "The Codex archive contains unsafe entries.");
      const extracted = release.source === "npm" ? path.join(staging, "npm") : runtime;
      if (release.source === "npm") yield* fs.makeDirectory(extracted);
      yield* runCommand(tarCommand, ["-xzf", archivePath, "-C", extracted]);
      if (release.source === "npm")
        yield* prepareCodexNpmLayout({
          fs,
          path,
          extracted,
          runtime,
          version: release.version,
          target: release.target,
          platform,
          arch,
        }).pipe(
          Effect.mapError((error) =>
            installationError("verify", `Invalid Codex npm package: ${error.message}`),
          ),
        );
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "verifying",
            message: "Checking Codex.",
          }) satisfies ProviderInstallState,
      );
      const executable = yield* fromDirectory(runtime, release.version, release.target);
      yield* validateRelease(executable, release.version);
      yield* fs.writeFileString(
        path.join(runtime, ".install-complete.json"),
        yield* encodeRecord({
          version: release.version,
          target: release.target,
          sha256,
          ...(release.source === "npm" ? { npmIntegrity: release.integrity } : {}),
        }),
        { flag: "wx", mode: 0o600 },
      );
      // Windows Defender or process rundown may retain codex.exe handles briefly after --version exits.
      const renameRuntime = fs.rename(runtime, destination);
      yield* platform === "win32"
        ? renameRuntime.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
        : renameRuntime;
      yield* activate();
    },
    Effect.scoped,
    Effect.catchTags({
      TimeoutError: (cause) =>
        installationError("transport", "The Codex download timed out. Retry installation.", cause),
      HttpClientError: (cause) => {
        const httpStatus =
          cause.reason._tag === "StatusCodeError" ? cause.reason.response.status : undefined;
        return new CodexInstallationError({
          operation: "transport",
          detail:
            httpStatus === undefined
              ? "The Codex download was interrupted. Check your internet connection, then retry installation."
              : `The Codex download server returned HTTP ${httpStatus}. Try again later.`,
          cause,
        });
      },
    }),
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Codex. Check disk space and directory access, then try again.",
      ),
    ),
  );
  const installLatest = Effect.fn("CodexInstallation.installLatest")(function* (
    packageTarget: string,
    installedVersion: string | null,
  ) {
    const release = yield* latestRelease(packageTarget);
    if (!release)
      return yield* installationError(
        "release",
        "No official Codex release for this computer is supported by this Cox version yet. Try again later.",
      );
    if (
      installedVersion &&
      compareSemverVersions(release.version, installedVersion) < 0 &&
      (yield* compatibility(installedVersion))?.status === "supported"
    ) {
      return yield* installationError(
        "release",
        "The available Codex release is older than the installed version. Keeping the current runtime.",
      );
    }
    yield* install(release).pipe(
      Effect.catch(
        Effect.fnUntraced(function* (error) {
          if (error.operation !== "transport" || release.source !== "github" || source !== "auto")
            return yield* error;
          const alternate = yield* fallback(packageTarget, error, release.version);
          yield* install(alternate).pipe(
            Effect.mapError((failure) =>
              installationError(
                failure.operation,
                `${error.detail} npm Registry: ${failure.detail}`,
              ),
            ),
          );
          if (cached && cached.release === release) cached = { ...cached, release: alternate };
        }),
      ),
    );
  });
  const start = gate
    .withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current)) return current;
        if (yield* reuseLocal()) return yield* SubscriptionRef.get(state);
        if (!target) {
          return yield* installationError(
            "start",
            `OpenAI does not publish a Codex runtime for ${platform}-${arch}. Use a supported remote environment or a custom executable.`,
          );
        }
        const operationId = yield* random.uuidV4();
        const next: ProviderInstallState = {
          ...current,
          operationId,
          phase: "downloading",
          downloadedBytes: 0,
          totalBytes: null,
          releaseCheckError: null,
          message: "Checking the latest Codex release.",
        };
        yield* SubscriptionRef.set(state, next);
        const work = installLatest(target, current.installedVersion).pipe(
          Effect.onError((cause) =>
            SubscriptionRef.update(state, (value) => {
              if (value.operationId !== operationId || value.phase === "succeeded") return value;
              const error = Cause.findErrorOption(cause);
              const cancelled = Cause.hasInterruptsOnly(cause);
              return {
                ...value,
                phase: cancelled ? "cancelled" : "failed",
                message: cancelled
                  ? "Installation cancelled. The previous runtime is unchanged."
                  : Option.isSome(error)
                    ? error.value.detail
                    : "Could not finish the Codex installation. Check disk space and directory access.",
              } satisfies ProviderInstallState;
            }),
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (running?.operationId === operationId) running = undefined;
            }),
          ),
        );
        const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
        running = { operationId, fiber };
        return next;
      }).pipe(Effect.uninterruptible),
    )
    .pipe(Effect.mapError(wrapFailure("start", "Could not start the Codex installation.")));

  const cancel = Effect.fn("CodexInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* installationError(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const remove = Effect.fn("CodexInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases > 0) {
            return yield* installationError(
              "remove",
              "Stop Codex sessions and sign-in flows before removing its managed runtime.",
            );
          }
          const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
          if (Option.isSome(realManaged)) {
            for (const binary of protectedBinaryPaths) {
              const resolved = yield* fs.realPath(binary).pipe(Effect.option);
              const candidate = Option.getOrElse(resolved, () => path.resolve(binary));
              if (candidate.startsWith(`${realManaged.value}${path.sep}`))
                return yield* installationError(
                  "remove",
                  "A provider instance uses a custom path inside managed Codex. Clear that path before removing it.",
                );
            }
          }
          yield* fs.remove(managedDirectory, { recursive: true, force: true });
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                installedVersion: null,
                executablePath: null,
                source: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
          yield* reuseLocal();
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove the managed Codex runtime. Check for open processes and try again.",
      ),
    ),
  );

  yield* Effect.gen(function* () {
    // Shared-home installs do not refresh parent mtimes; remove only staging directories far older than the 45-minute download cap.
    let canRemove = false;
    if (yield* fs.exists(managedDirectory)) {
      const entries = yield* fs
        .readDirectory(managedDirectory)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const now = yield* Clock.currentTimeMillis;
      for (const entry of entries) {
        if (!entry.startsWith(".install-") && !entry.startsWith(".active-")) continue;
        const target = path.join(managedDirectory, entry);
        const info = yield* fs.stat(target).pipe(Effect.option);
        if (Option.isNone(info)) continue;
        const modifiedAt = Option.match(info.value.mtime, {
          onNone: () => now,
          onSome: (date) => date.getTime(),
        });
        if (now - modifiedAt < STAGING_STALE_AFTER_MS) continue;
        yield* fs.remove(target, { recursive: true, force: true }).pipe(Effect.ignore);
      }
      // Keep the empty root to avoid racing new staging directories; unreadable roots remain removable.
      const remaining = yield* fs.readDirectory(managedDirectory).pipe(Effect.option);
      canRemove = Option.isNone(remaining) || remaining.value.length > 0;
    }
    yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove }));
    if (yield* reuseLocal()) return;
    if (!(yield* fs.exists(activePath))) return;
    const active = yield* readRecord(activePath, ActiveRelease);
    const installed = yield* completedRelease(active.version);
    yield* syncCurrentLink(installed.version);
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          installedVersion: installed.version,
          executablePath: installed.executablePath,
          source: "managed",
        }) satisfies ProviderInstallState,
    );
  }).pipe(
    Effect.catch(() =>
      SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "failed",
            message: "The managed Codex runtime is incomplete. Remove it and reinstall.",
          }) satisfies ProviderInstallState,
      ),
    ),
  );

  return CodexInstallation.of({
    managedDirectory,
    resolve,
    acquire,
    compatibility,
    latestVersion:
      target === null
        ? Effect.succeed(null)
        : latestRelease(target).pipe(
            Effect.map((release) => release?.version ?? null),
            Effect.orElseSucceed(() => null),
          ),
    start,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    remove,
  });
});

export const managedCodexMaintenance = (
  installation: CodexInstallation["Service"],
): ProviderMaintenanceCapabilities => ({
  ...makeManualOnlyProviderMaintenanceCapabilities({ provider: DRIVER, packageName: null }),
  lookupLatestVersion: installation.latestVersion,
  latestVersionCacheKey: "codex-managed-release",
});
