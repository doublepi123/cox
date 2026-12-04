// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest.
import { createHash } from "node:crypto";

import {
  ProviderDriverKind,
  ProviderSetupError,
  type ProviderInstallState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  CommandResolutionCache,
  resolveCommandPath,
  resolveSpawnCommand,
} from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  GROK_BUILD_STABLE_FEEDS,
  compareGrokBuildVersions,
  grokBuildArtifactNames,
  parseGrokBuildSha256,
  parseGrokBuildStableVersion,
  parseGrokBuildVersion,
  windowsGrokBuildSignatureAccepted,
} from "./grokBuildArtifacts.ts";
import { withGrokRuntimeActivation } from "./grokRuntimeLifecycle.ts";

export { compareGrokBuildVersions, parseGrokBuildVersion } from "./grokBuildArtifacts.ts";

const DRIVER = ProviderDriverKind.make("cursorCli");
const isProviderSetupError = Schema.is(ProviderSetupError);
const MAX_METADATA_BYTES = 4096;
const MAX_BINARY_BYTES = 1024 * 1024 * 1024;
const KEPT_VERSIONS = 2;
// Every configured instance on the same Cox host uses the same managed installation.
const activeInstalls = new Map<string, symbol>();
export const makeCursorCliInstallation = Effect.fn("makeCursorCliInstallation")(
  function* (options: {
    readonly instanceId: ProviderInstanceId;
    readonly baseDir: string;
    readonly binaryPath?: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly onChanged: Effect.Effect<void>;
    readonly canActivate?: Effect.Effect<boolean>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const http = yield* HttpClient.HttpClient;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const scope = yield* Scope.Scope;
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    const hostEnvironment = yield* HostProcess.Environment;
    const systemRoot = Object.entries(hostEnvironment).find(
      ([key]) => key.toUpperCase() === "SYSTEMROOT",
    )?.[1];
    const directory = path.join(options.baseDir, "tools", "grok-build");
    const versionsDirectory = path.join(directory, "versions");
    const binDirectory = path.join(directory, "bin");
    const executableName = platform === "win32" ? "grok.exe" : "grok";
    const executablePath = path.join(binDirectory, executableName);
    const pathKey =
      Object.keys(options.environment).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    const environment: NodeJS.ProcessEnv = {
      ...options.environment,
      GROK_DISABLE_AUTOUPDATER: "1",
      [pathKey]: [binDirectory, options.environment[pathKey]]
        .filter(Boolean)
        .join(platform === "win32" ? ";" : ":"),
    };
    const customBinary = Boolean(
      options.binaryPath && options.binaryPath !== "grok" && options.binaryPath !== "cursor-agent",
    );
    const error = (operation: string, detail: string) =>
      new ProviderSetupError({ instanceId: options.instanceId, operation, detail });
    const lock = yield* Semaphore.make(1);
    let running: { readonly id: string; readonly fiber: Fiber.Fiber<void> } | undefined;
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

    const command = Effect.fn("CursorCliInstallation.command")(function* (
      binary: string,
      args: ReadonlyArray<string>,
      failureDetail: string,
      overrides: NodeJS.ProcessEnv = {},
    ) {
      const resolved = yield* resolveSpawnCommand(binary, args, { env: environment });
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          env: { ...environment, ...overrides, NO_COLOR: "1", NO_OPEN_BROWSER: "1" },
          shell: resolved.shell,
          stdin: "ignore",
        }),
      );
      const [stdout, , code] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 16 * 1024 * 1024 }),
          Stream.runDrain(child.stderr),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (code !== 0) return yield* error("install", failureDetail);
      return stdout.text;
    }, Effect.scoped);

    const resolveExecutable = Effect.suspend(() =>
      resolveCommandPath(customBinary ? options.binaryPath! : "grok", {
        env: environment,
      }).pipe(Effect.provideService(CommandResolutionCache, new Map())),
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const readExecutableVersion = (binary: string) =>
      command(binary, ["--version"], "Grok Build did not start.").pipe(
        Effect.map(parseGrokBuildVersion),
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => undefined),
      );
    const isManaged = (binary: string) => path.resolve(binary) === path.resolve(executablePath);
    const managedVersion = Effect.gen(function* () {
      if (customBinary) return undefined;
      const binary = yield* resolveExecutable;
      return binary && isManaged(binary) ? yield* readExecutableVersion(binary) : undefined;
    });
    const inspect = Effect.gen(function* () {
      const resolved = yield* resolveExecutable;
      const version = resolved ? yield* readExecutableVersion(resolved) : undefined;
      yield* SubscriptionRef.update(state, (current): ProviderInstallState => ({
        ...current,
        installedVersion: version ?? null,
        executablePath: version ? (resolved ?? null) : null,
        ...(version && resolved ? { source: isManaged(resolved) ? "managed" : "local" } : {}),
      }));
    });

    const readText = (url: string) =>
      http.execute(HttpClientRequest.get(url)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) =>
          collectUint8StreamText({ stream: response.stream, maxBytes: MAX_METADATA_BYTES }),
        ),
        Effect.map(({ text, truncated, invalidUtf8 }) => (truncated || invalidUtf8 ? "" : text)),
        Effect.timeout("15 seconds"),
      );

    const latestArtifact = Effect.gen(function* () {
      const pointer = platform === "win32" ? "latest-windows" : "latest";
      for (const base of GROK_BUILD_STABLE_FEEDS) {
        const version = yield* readText(`${base}/${pointer}`).pipe(
          Effect.map(parseGrokBuildStableVersion),
          Effect.orElseSucceed(() => undefined),
        );
        if (version) return { version, base };
      }
      return yield* error("install", "Could not read the latest official Grok Build 2.x release.");
    });

    const selectArtifact = Effect.fn("GrokBuildInstallation.selectArtifact")(function* (
      version: string,
      base: string,
    ) {
      const names = grokBuildArtifactNames(version, platform, arch);
      if (!names.length)
        return yield* error(
          "install",
          `Grok Build does not publish a CLI for ${platform}-${arch}.`,
        );
      for (const name of names) {
        for (const feed of [base, ...GROK_BUILD_STABLE_FEEDS.filter((entry) => entry !== base)]) {
          const url = `${feed}/${name}`;
          const digest = yield* readText(`${url}.sha256`).pipe(
            Effect.map(parseGrokBuildSha256),
            Effect.orElseSucceed(() => undefined),
          );
          if (digest) return { url, digest };
        }
      }
      return yield* error(
        "verify",
        "No verified official Grok Build artifact was found for this computer.",
      );
    });

    const pruneVersions = Effect.fn("GrokBuildInstallation.pruneVersions")(
      function* (keep: string) {
        const entries = yield* fs.readDirectory(versionsDirectory);
        const stale = entries
          .filter((entry) => entry !== keep && parseGrokBuildStableVersion(entry) === entry)
          .sort((left, right) => compareGrokBuildVersions(right, left))
          .slice(KEPT_VERSIONS - 1);
        yield* Effect.forEach(stale, (entry) =>
          fs.remove(path.join(versionsDirectory, entry), { recursive: true }),
        );
      },
      Effect.catch((cause) => Effect.logWarning("Could not remove old Grok Build versions", cause)),
    );

    const ensureIdle = Effect.gen(function* () {
      if (options.canActivate && !(yield* options.canActivate))
        return yield* error(
          "update",
          "Wait for running Grok Build sessions to stop, then retry the update.",
        );
    });

    const rename = (from: string, to: string) => {
      const move = fs.rename(from, to);
      return platform === "win32"
        ? move.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
        : move;
    };

    const install = Effect.gen(function* () {
      const { version, base } = yield* latestArtifact;
      const installed = yield* resolveExecutable;
      if (installed) {
        const installedVersion = yield* readExecutableVersion(installed);
        const relative = installedVersion && compareGrokBuildVersions(installedVersion, version);
        if (installedVersion && (relative === 1 || (relative === 0 && isManaged(installed)))) {
          return { version: installedVersion, executablePath: installed };
        }
      }
      const { url, digest } = yield* selectArtifact(version, base);
      yield* SubscriptionRef.update(state, (current): ProviderInstallState => ({
        ...current,
        version,
        message: "Downloading Grok Build.",
      }));
      yield* fs.makeDirectory(versionsDirectory, { recursive: true, mode: 0o700 });
      const staging = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".install-" });
      const packageDir = path.join(staging, "verified");
      yield* fs.makeDirectory(packageDir, { mode: 0o700 });
      const staged = path.join(packageDir, executableName);
      const response = yield* http
        .execute(HttpClientRequest.get(url))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const totalBytes = Option.getOrNull(
        Option.fromNullishOr(response.headers["content-length"]).pipe(
          Option.map(Number),
          Option.filter((value) => Number.isSafeInteger(value) && value > 0),
        ),
      );
      if (totalBytes !== null && totalBytes > MAX_BINARY_BYTES)
        return yield* error("download", "The Grok Build download is larger than expected.");
      yield* SubscriptionRef.update(state, (current) => ({ ...current, totalBytes }));
      const hash = createHash("sha256");
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.gen(function* () {
            downloadedBytes += chunk.byteLength;
            if (downloadedBytes > MAX_BINARY_BYTES)
              return yield* error("download", "The Grok Build download is larger than expected.");
            hash.update(chunk);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt >= 250) {
              lastProgressAt = now;
              yield* SubscriptionRef.update(state, (current) => ({ ...current, downloadedBytes }));
            }
          }),
        ),
        Stream.run(fs.sink(staged, { flag: "wx", mode: 0o600 })),
      );
      if (!downloadedBytes || (totalBytes !== null && downloadedBytes !== totalBytes))
        return yield* error(
          "download",
          "The Grok Build download was incomplete. Retry installation.",
        );
      yield* SubscriptionRef.update(state, (current): ProviderInstallState => ({
        ...current,
        downloadedBytes,
        phase: "verifying",
        message: "Checking Grok Build.",
      }));
      if (hash.digest("hex") !== digest)
        return yield* error(
          "verify",
          "The downloaded Grok Build checksum did not match the official release.",
        );
      if (platform === "win32") {
        const verifier =
          "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
          "$s = Get-AuthenticodeSignature -LiteralPath $env:COX_GROK_VERIFY_PATH; " +
          "[Console]::WriteLine([string]$s.Status); " +
          "[Console]::WriteLine([string]($null -ne $s.TimeStamperCertificate)); " +
          "[Console]::WriteLine($s.SignerCertificate.Subject)";
        if (!systemRoot || !path.isAbsolute(systemRoot))
          return yield* error("verify", "Unable to locate the Windows trust verifier.");
        const report = yield* command(
          path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(verifier, "utf16le").toString("base64"),
          ],
          "Windows could not verify the Grok Build publisher.",
          { COX_GROK_VERIFY_PATH: staged },
        ).pipe(Effect.timeout("60 seconds"));
        if (!windowsGrokBuildSignatureAccepted(report))
          return yield* error(
            "verify",
            "The Windows Grok Build artifact is not timestamp-signed by the official publisher.",
          );
      } else {
        yield* fs.chmod(staged, 0o700);
      }
      const stagedVersion = parseGrokBuildVersion(
        yield* command(staged, ["--version"], "The downloaded Grok Build did not start.", {
          GROK_HOME: path.join(staging, "grok-home"),
          GROK_AUTH_PATH: path.join(staging, "grok-home", "auth.json"),
          XAI_API_KEY: undefined,
          CURSOR_API_KEY: undefined,
          GROK_AUTH: undefined,
        }).pipe(Effect.timeout("60 seconds")),
      );
      if (stagedVersion !== version)
        return yield* error("verify", "The downloaded Grok Build reported an unexpected version.");
      // Prepare copies before reserving the runtime activation gate. Existing provider
      // binaries are untouched until the last atomic rename.
      const destination = path.join(versionsDirectory, version);
      if (!(yield* fs.exists(destination))) yield* rename(packageDir, destination);
      yield* fs.makeDirectory(binDirectory, { recursive: true, mode: 0o700 });
      // Use the bytes just checked, even if an interrupted attempt left a version directory.
      const source = (yield* fs.exists(staged)) ? staged : path.join(destination, executableName);
      const temporary = path.join(staging, executableName);
      if (platform === "win32" || source === staged) {
        yield* fs.copyFile(source, temporary);
        if (platform !== "win32") yield* fs.chmod(temporary, 0o700);
      } else {
        yield* fs.symlink(source, temporary);
      }
      yield* ensureIdle;
      const activated = yield* withGrokRuntimeActivation(
        rename(temporary, executablePath).pipe(Effect.as(true), Effect.uninterruptible),
      );
      if (!activated)
        return yield* error(
          "update",
          "Wait for running Grok Build sessions to stop, then retry the update.",
        );
      yield* pruneVersions(version);
      return { version, executablePath };
    }).pipe(Effect.scoped, Effect.timeout("45 minutes"));

    const runInstallation = (token: symbol) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const result = yield* restore(install).pipe(Effect.exit);
          running = undefined;
          if (activeInstalls.get(directory) === token) activeInstalls.delete(directory);
          if (Exit.isSuccess(result)) yield* options.onChanged;
          const failure = Exit.isFailure(result)
            ? Option.getOrUndefined(Cause.findErrorOption(result.cause))
            : undefined;
          yield* SubscriptionRef.update(state, (current): ProviderInstallState =>
            Exit.isSuccess(result)
              ? {
                  ...current,
                  phase: "succeeded",
                  version: result.value.version,
                  installedVersion: result.value.version,
                  executablePath: result.value.executablePath,
                  source: result.value.executablePath === executablePath ? "managed" : "local",
                  message: null,
                }
              : {
                  ...current,
                  phase: Cause.hasInterruptsOnly(result.cause) ? "cancelled" : "failed",
                  message: Cause.hasInterruptsOnly(result.cause)
                    ? "Grok Build installation or update cancelled."
                    : isProviderSetupError(failure)
                      ? failure.detail
                      : "Could not install or update Grok Build. Check your connection and disk space, then retry.",
                },
          );
        }),
      );

    const start = lock
      .withPermit(
        Effect.gen(function* () {
          if (running && !running.fiber.pollUnsafe()) return yield* SubscriptionRef.get(state);
          if (customBinary)
            return yield* error(
              "install",
              "Clear the custom binary path before installing Grok Build in Cox.",
            );
          yield* ensureIdle;
          const id = yield* random.uuidV4();
          if (activeInstalls.has(directory))
            return yield* error(
              "update",
              "A Grok Build installation or update is already running.",
            );
          const token = Symbol();
          activeInstalls.set(directory, token);
          yield* SubscriptionRef.update(state, (current): ProviderInstallState => ({
            ...current,
            operationId: id,
            phase: "downloading",
            downloadedBytes: 0,
            totalBytes: null,
            message: "Checking the latest Grok Build version.",
          }));
          running = {
            id,
            fiber: yield* runInstallation(token).pipe(
              Effect.interruptible,
              Effect.forkIn(scope, { startImmediately: true }),
            ),
          };
          return yield* SubscriptionRef.get(state);
        }).pipe(Effect.uninterruptible),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProviderSetupError(cause)
            ? cause
            : error("install", "Could not start Grok Build installation or update. Try again."),
        ),
      );
    const cancel = (operationId: string) =>
      lock.withPermit(
        Effect.gen(function* () {
          if (running?.id === operationId) yield* Fiber.interrupt(running.fiber);
          return yield* SubscriptionRef.get(state);
        }),
      );
    const changes = Stream.unwrap(inspect.pipe(Effect.as(SubscriptionRef.changes(state))));
    return {
      start,
      cancel,
      changes,
      latestVersion: latestArtifact.pipe(
        Effect.map(({ version }) => version),
        Effect.orElseSucceed(() => null),
      ),
      resolveExecutable,
      managedVersion,
      canAutoUpdate: managedVersion.pipe(Effect.map(Boolean)),
      environment,
      pathKey,
      executablePath,
      isInstalling: Effect.sync(() => activeInstalls.has(directory)),
    };
  },
);
