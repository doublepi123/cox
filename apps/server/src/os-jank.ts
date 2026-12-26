import * as CliError from "effect/cli/CliError";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  buildEnvironmentCaptureCommand,
  extractEnvironmentValues,
  listExistingPosixCliDirs,
  listLoginShellCandidates,
  makeWindowsPathReader,
  mergePathEntries,
  mergePathValues,
  resolveWindowsEnvironment,
  setWindowsPath,
  spawnPosixProbe,
  WindowsPathRegistry,
  WindowsShellEnvironment,
} from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";

// A single-executable server resolves packages on disk only through `require`.
const requireForKoffi = NodeModule.createRequire(import.meta.url);
const readWindowsPath = makeWindowsPathReader(
  async () => requireForKoffi("koffi") as typeof import("koffi"),
);

function logPathHydrationWarning(message: string, error?: unknown): void {
  process.stderr.write(
    `[server] ${message} ${error instanceof Error ? error.message : (error ?? "")}\n`,
  );
}

// __MISE_DIFF is mise's record of the PATH entries it added. It must travel
// with the shell's PATH, or `mise x` can rebuild PATH behind a same-named
// wrapper (`exec mise x claude -- claude`) that then re-runs itself forever.
const CLI_CONFIG_DIRS = ["AZURE_CONFIG_DIR", "GH_CONFIG_DIR", "GLAB_CONFIG_DIR"] as const;
const LOGIN_SHELL_ENV_NAMES = [
  ...CLI_CONFIG_DIRS,
  "PATH",
  "__MISE_DIFF",
  "FNM_MULTISHELL_PATH",
  "JAVA_HOME",
  "COX_FEATURE_FLAGS",
] as const;
const LOGIN_SHELL_TIMEOUT = Duration.seconds(5);
const SLOW_LOGIN_SHELL_TIMEOUT = Duration.seconds(20);

export class PosixProbeTimeoutError extends Data.TaggedError("PosixProbeTimeoutError")<{
  readonly message: string;
}> {}

class PosixProbeError extends Data.TaggedError("PosixProbeError")<{
  readonly message: string;
}> {}

type Probe = (
  file: string,
  args: ReadonlyArray<string>,
  timeout: Duration.Duration,
) => Effect.Effect<string, PosixProbeError | PosixProbeTimeoutError>;

export const PosixProbeTimeoutStart = Context.Reference<Effect.Effect<void>>(
  "cox/PosixProbeTimeoutStart",
  { defaultValue: () => Effect.void },
);

const runPosixProbe: Probe = (file, args, timeout) => {
  const read = Effect.callback<string, PosixProbeError>((resume) => {
    const fail = (cause: unknown) =>
      resume(Effect.fail(new PosixProbeError({ message: String(cause) })));
    try {
      const child = spawnPosixProbe(file, args);
      child.once("error", fail);
      if (child.pid === undefined) return;
      const stop = () => {
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.unref();
      };
      const chunks: Buffer[] = [];
      let bytes = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          stop();
          fail(`${file} exceeded the probe output limit.`);
          return;
        }
        chunks.push(chunk);
      });
      child.stdout.once("error", (error) => {
        stop();
        fail(error);
      });
      child.once("close", (code) => {
        if (code === 0) resume(Effect.succeed(Buffer.concat(chunks).toString("utf8")));
        else fail(`${file} exited with code ${code}.`);
      });
      return Effect.sync(stop);
    } catch (cause) {
      fail(cause);
    }
  });
  const expire = PosixProbeTimeoutStart.pipe(
    Effect.flatten,
    Effect.andThen(Effect.sleep(timeout)),
    Effect.andThen(Effect.fail(new PosixProbeTimeoutError({ message: `${file} timed out.` }))),
  );
  return Effect.raceFirst(read, expire);
};

export const PosixShellProbe = Context.Reference<Probe>("cox/PosixShellProbe", {
  defaultValue: () => runPosixProbe,
});

function applyLoginShellEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  shellEnvironment: Partial<Record<string, string>>,
  fallbackPath?: string,
): void {
  const shellPath = shellEnvironment.PATH;
  // fnm gives every probe shell its own multishell folder; drop the last probe's on a re-read.
  const multishell = shellPath ? shellEnvironment.FNM_MULTISHELL_PATH : undefined;
  const staleMultishell = multishell ? env.FNM_MULTISHELL_PATH : undefined;
  // The probe inherits our PATH, so the stale folder is in the shell's PATH too.
  const withoutStale = (path: string | undefined) =>
    staleMultishell && staleMultishell !== multishell
      ? path
          ?.split(":")
          .filter((entry) => entry !== staleMultishell && !entry.startsWith(`${staleMultishell}/`))
          .join(":")
      : path;
  const mergedPath = mergePathEntries(
    withoutStale(shellPath ?? fallbackPath),
    withoutStale(env.PATH),
    platform,
  );
  if (mergedPath) {
    env.PATH = mergedPath;
  }
  if (shellPath && shellEnvironment.__MISE_DIFF) {
    env.__MISE_DIFF = shellEnvironment.__MISE_DIFF;
  }
  if (multishell) {
    env.FNM_MULTISHELL_PATH = multishell;
  }
  // Android SDK tools are Java programs. A keg-only JDK (Homebrew's openjdk)
  // is only reachable through the JAVA_HOME the shell profile sets.
  if (!env.JAVA_HOME && shellEnvironment.JAVA_HOME) {
    env.JAVA_HOME = shellEnvironment.JAVA_HOME;
  }
  // A headless server (systemd, launchd) reads no profile, yet flags belong where users export them.
  if (env.COX_FEATURE_FLAGS === undefined && shellEnvironment.COX_FEATURE_FLAGS) {
    env.COX_FEATURE_FLAGS = shellEnvironment.COX_FEATURE_FLAGS;
  }
  for (const key of CLI_CONFIG_DIRS) {
    if (env[key] === undefined && shellEnvironment[key]) {
      env[key] = shellEnvironment[key];
    }
  }
}

export const readPosixPath = Effect.fn("readPosixPath")(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin" && platform !== "linux") return;
  const env = yield* HostProcess.Environment;
  const probe = yield* PosixShellProbe;
  let shellEnvironment: Partial<Record<string, string>> = {};
  let waitedForSlowShell = false;
  for (const shell of listLoginShellCandidates(platform, env.SHELL)) {
    const args = ["-ilc", buildEnvironmentCaptureCommand(shell, LOGIN_SHELL_ENV_NAMES)];
    let output = yield* Effect.result(probe(shell, args, LOGIN_SHELL_TIMEOUT));
    if (output._tag === "Failure") {
      logPathHydrationWarning(`Failed to read PATH from login shell ${shell}.`, output.failure);
      // A profile can be slow only while the machine boots. Wait for it once,
      // here: providers copy this env when they are built, so a later read
      // would never reach them.
      if (!waitedForSlowShell && output.failure instanceof PosixProbeTimeoutError) {
        waitedForSlowShell = true;
        output = yield* Effect.result(probe(shell, args, SLOW_LOGIN_SHELL_TIMEOUT));
        if (output._tag === "Failure") {
          logPathHydrationWarning(
            `Failed to read PATH from slow login shell ${shell}.`,
            output.failure,
          );
        }
      }
    }

    if (output._tag === "Success") {
      shellEnvironment = extractEnvironmentValues(output.success, LOGIN_SHELL_ENV_NAMES);
      if (shellEnvironment.PATH) break;
    }
  }

  const launchctlPath =
    platform === "darwin" && !shellEnvironment.PATH
      ? yield* probe("/bin/launchctl", ["getenv", "PATH"], Duration.seconds(2)).pipe(
          Effect.map((value) => value.trim() || undefined),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  return { shellEnvironment, launchctlPath };
});

export const StartupPosixPath = Context.Reference<ReturnType<typeof readPosixPath>>(
  "cox/StartupPosixPath",
  { defaultValue: () => readPosixPath() },
);

const hydratePosixPath = Effect.fn("hydratePosixPath")(function* (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  const result = yield* StartupPosixPath.pipe(Effect.flatten);
  if (!result) return;
  const { shellEnvironment, launchctlPath } = result;
  applyLoginShellEnvironment(env, platform, shellEnvironment, launchctlPath);
  if (!shellEnvironment.PATH && !launchctlPath) {
    const withCliDirs = mergePathEntries(
      env.PATH,
      listExistingPosixCliDirs(env, platform).join(":"),
      platform,
    );
    if (withCliDirs) env.PATH = withCliDirs;
  }
});

export function hydratePosixHome(
  env: NodeJS.ProcessEnv,
  resolveHomeDir = () => NodeOS.userInfo().homedir,
): void {
  if ((env.HOME?.trim() ?? "").length > 0) return;

  const homeDir = resolveHomeDir();
  if (homeDir.length > 0) {
    env.HOME = homeDir;
  }
}

export const fixPath = Effect.fn("fixPath")(function* (options?: {
  readonly shellEnvironmentPrepared?: boolean | undefined;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;

  if (platform === "win32") {
    // Desktop already populated the child env; repeating PowerShell probes costs seconds.
    if (options?.shellEnvironmentPrepared === true) return;
    const repairedEnvironment = yield* resolveWindowsEnvironment(env).pipe(
      Effect.provideService(WindowsPathRegistry, readWindowsPath),
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
          return {} as Partial<NodeJS.ProcessEnv>;
        }),
      ),
    );
    for (const [key, value] of Object.entries(repairedEnvironment)) {
      if (value === undefined) continue;
      if (key === "PATH") {
        setWindowsPath(env, value);
      } else {
        env[key] = value;
      }
    }
    return;
  }

  if (platform !== "darwin" && platform !== "linux") return;

  yield* Effect.sync(() => hydratePosixHome(env)).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        logPathHydrationWarning("Failed to hydrate HOME from the user account.", defect);
      }),
    ),
  );
  if (options?.shellEnvironmentPrepared === true) return;
  yield* hydratePosixPath(env, platform).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
      }),
    ),
  );
});

const readLoginShellOutput = Effect.fn("readLoginShellOutput")(
  function* (shell: string, names: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(shell, ["-ilc", buildEnvironmentCaptureCommand(shell, names)], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        // A profile that traps SIGTERM would otherwise hold the scope open
        // past the timeout while cleanup waits for the exit.
        forceKillAfter: "1 second",
      }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
      { concurrency: 2 },
    );
    if (exitCode === 0) return stdout;
    yield* Effect.logWarning(
      `Login shell ${shell} exited with code ${exitCode} while reading its environment.`,
    );
    return "";
  },
  Effect.scoped,
  Effect.timeoutOption(LOGIN_SHELL_TIMEOUT),
);

// Runs even when the desktop prepared the environment: that capture was taken
// once at launch. Only the user's own shell counts; a fallback shell's PATH is
// not their environment. Failure leaves PATH alone.
export const refreshPathFromLoginShell = Effect.fn("refreshPathFromLoginShell")(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin" && platform !== "linux") return;
  const env = yield* HostProcess.Environment;
  const [shell] = listLoginShellCandidates(platform, env.SHELL);
  if (!shell) return;

  const output = yield* readLoginShellOutput(shell, LOGIN_SHELL_ENV_NAMES).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`Failed to read PATH from login shell ${shell}.`, cause).pipe(
        Effect.as(Option.some("")),
      ),
    ),
  );
  if (Option.isNone(output)) {
    yield* Effect.logWarning(
      `Timed out reading PATH from login shell ${shell} after ${Duration.format(LOGIN_SHELL_TIMEOUT)}; PATH is unchanged.`,
    );
    return;
  }
  const shellEnvironment = extractEnvironmentValues(output.value, LOGIN_SHELL_ENV_NAMES);
  if (shellEnvironment.PATH) {
    applyLoginShellEnvironment(env, platform, shellEnvironment);
  } else {
    yield* Effect.logWarning(`Login shell ${shell} printed no PATH; PATH is unchanged.`);
  }
});

/**
 * Reads `names` from the user's login shell, where a desktop launch never saw their exports.
 * Gives nothing on Windows or when the shell can't be read.
 */
export const readLoginShellVariables = Effect.fn("readLoginShellVariables")(function* (
  names: ReadonlyArray<string>,
) {
  const platform = yield* HostProcess.Platform;
  if (names.length === 0 || (platform !== "darwin" && platform !== "linux")) return {};
  const [shell] = listLoginShellCandidates(platform, (yield* HostProcess.Environment).SHELL);
  if (!shell) return {};
  const output = yield* readLoginShellOutput(shell, names).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`Failed to read variables from login shell ${shell}.`, cause).pipe(
        Effect.as(Option.none<string>()),
      ),
    ),
  );
  return Option.isNone(output) ? {} : extractEnvironmentValues(output.value, names);
});

// Installers write PATH to the registry, which the server's launch-time PATH never sees again.
// Returns whether PATH gained a directory.
export const refreshWindowsPath = Effect.fn("refreshWindowsPath")(function* () {
  if ((yield* HostProcess.Platform) !== "win32") return false;
  const env = yield* HostProcess.Environment;
  const readEnvironment = yield* WindowsShellEnvironment;
  const { PATH: registryPath } = yield* readEnvironment(["PATH"], { loadProfile: false }).pipe(
    Effect.provideService(WindowsPathRegistry, readWindowsPath),
  );
  const currentPath = env.PATH ?? env.Path ?? env.path;
  const mergedPath = mergePathValues(currentPath, registryPath, "win32");
  if (!mergedPath || mergedPath === currentPath) return false;
  setWindowsPath(env, mergedPath);
  return true;
});

export const expandHomePath = Effect.fn(function* (input: string) {
  const { join } = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  if (input === "~") {
    return home;
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return join(home, input.slice(2));
  }
  return input;
});

export const resolveBaseDir = Effect.fn(function* (raw: string | undefined) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const candidate = raw?.trim()
    ? path.resolve(yield* expandHomePath(raw.trim()))
    : path.join(home, ".cox");
  const canonical = Effect.fn(function* (value: string) {
    let existing = value;
    const suffix: string[] = [];
    for (;;) {
      const real = yield* fs.realPath(existing).pipe(Effect.option);
      if (Option.isSome(real)) return path.join(real.value, ...suffix);
      const parent = path.dirname(existing);
      if (parent === existing) return value;
      suffix.unshift(path.basename(existing));
      existing = parent;
    }
  });
  const protectedHome = yield* canonical(path.join(home, ".t3"));
  const resolved = yield* canonical(candidate);
  const relative = path.relative(protectedHome, resolved);
  if (
    relative === "" ||
    (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    return yield* new CliError.UserError({
      cause:
        "Cox refuses to use live ~/.t3 state. Choose ~/.cox or a checkout-local .cox directory.",
    });
  }
  return candidate;
});

export const refreshHostPath = Effect.fn("refreshHostPath")(function* () {
  yield* refreshPathFromLoginShell();
  yield* refreshWindowsPath();
});
