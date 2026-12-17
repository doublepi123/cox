import * as NodePath from "@effect/platform-node/NodePath";
import {
  EDITORS,
  ExternalLauncherError,
  ExternalLauncherBrowserSpawnError,
  ExternalLauncherCommandNotFoundError,
  ExternalLauncherEditorSpawnError,
  ExternalLauncherNoDesktopSessionError,
  ExternalLauncherRevealTargetMissingError,
  ExternalLauncherUnknownEditorError,
  ExternalLauncherUnsupportedEditorError,
  ExternalLauncherUnsupportedTargetError,
  type EditorId,
  type FileManagerRevealKind,
  type LaunchEditorInput,
} from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "./appImageRuntimeEnv.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { resolveEditorCommand } from "@t3tools/shared/editor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isCommandAvailable, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { toWslDrivePath } from "../workspace/wslDrivePath.ts";
import * as WindowsShellOpen from "./windowsShellOpen.ts";
export {
  ExternalLauncherError,
  ExternalLauncherBrowserSpawnError,
  ExternalLauncherCommandNotFoundError,
  ExternalLauncherEditorSpawnError,
  ExternalLauncherNoDesktopSessionError,
  ExternalLauncherUnknownEditorError,
  ExternalLauncherUnsupportedEditorError,
  ExternalLauncherUnsupportedTargetError,
  ExternalLauncherRevealTargetMissingError,
} from "@t3tools/contracts";
export type { LaunchEditorInput };
interface EditorLaunch {
  readonly editor: EditorId;
  readonly target: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly detached?: boolean;
  readonly waitForExit?: boolean;
}

interface ProcessLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly options: ChildProcess.CommandOptions;
  readonly waitForExit?: boolean;
}

interface TargetPathAndPosition {
  readonly path: string;
  readonly line: string;
  readonly column: Option.Option<string>;
}

// cmd shims reparse %* after escaping is gone; newlines and quotes can expose shell operators.
const WINDOWS_SHIM_UNSAFE_ARG_PATTERN = /[\u0000-\u001f\u007f"]/;
const TARGET_WITH_POSITION_PATTERN = /^(.*?):(\d+)(?::(\d+))?$/;
const POWERSHELL_ARGUMENTS_PREFIX = [
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-EncodedCommand",
] as const;

// Detached Windows PowerShell exits 0 without executing; only WSL interop keeps detached launches.
const WINDOWS_POWERSHELL_DETACHED = false;

const DETACHED_IGNORE_STDIO_OPTIONS = {
  detached: true,
  stdin: "ignore",
  stdout: "ignore",
  stderr: "ignore",
} as const satisfies ChildProcess.CommandOptions;

const compactEnv = (input: Record<string, Option.Option<string>>): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) =>
      Option.match(value, {
        onNone: () => [],
        onSome: (resolved) => [[key, resolved]],
      }),
    ),
  );

const BrowserLaunchEnvConfig = Config.all({
  SYSTEMROOT: Config.String("SYSTEMROOT").pipe(Config.option),
  windir: Config.String("windir").pipe(Config.option),
  WSL_DISTRO_NAME: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
  WSL_INTEROP: Config.String("WSL_INTEROP").pipe(Config.option),
  SSH_CONNECTION: Config.String("SSH_CONNECTION").pipe(Config.option),
  SSH_TTY: Config.String("SSH_TTY").pipe(Config.option),
  container: Config.String("container").pipe(Config.option),
  DISPLAY: Config.String("DISPLAY").pipe(Config.option),
  WAYLAND_DISPLAY: Config.String("WAYLAND_DISPLAY").pipe(Config.option),
}).pipe(Config.map(compactEnv));

const CommandLookupEnvConfig = Config.all({
  PATH: Config.String("PATH").pipe(Config.option),
  Path: Config.String("Path").pipe(Config.option),
  path: Config.String("path").pipe(Config.option),
  PATHEXT: Config.String("PATHEXT").pipe(Config.option),
  HOME: Config.String("HOME").pipe(Config.option),
  LOCALAPPDATA: Config.String("LOCALAPPDATA").pipe(Config.option),
  ProgramFiles: Config.String("ProgramFiles").pipe(Config.option),
  ProgramW6432: Config.String("ProgramW6432").pipe(Config.option),
  XDG_DATA_HOME: Config.String("XDG_DATA_HOME").pipe(Config.option),
  "ProgramFiles(x86)": Config.String("ProgramFiles(x86)").pipe(Config.option),
}).pipe(Config.map(compactEnv));

const readBrowserLaunchEnv = BrowserLaunchEnvConfig.pipe(Effect.orElseSucceed(() => ({})));
const readCommandLookupEnv = CommandLookupEnvConfig.pipe(Effect.orElseSucceed(() => ({})));

function parseTargetPathAndPosition(target: string): Option.Option<TargetPathAndPosition> {
  const match = TARGET_WITH_POSITION_PATTERN.exec(target);
  if (!match?.[1] || !match[2]) {
    return Option.none();
  }

  return Option.some({
    path: match[1],
    line: match[2],
    column: Option.fromUndefinedOr(match[3]),
  });
}

function resolveCommandEditorArgs(
  editor: (typeof EDITORS)[number],
  target: string,
  isDirectory: boolean,
  projectRoot: string | undefined,
  position: LaunchEditorInput["position"],
): ReadonlyArray<string> {
  const parsedTarget =
    position === undefined
      ? parseTargetPathAndPosition(target)
      : Option.fromUndefinedOr(position.line).pipe(
          Option.map((line) => ({
            path: target,
            line: String(line),
            column: Option.fromUndefinedOr(position.column).pipe(Option.map(String)),
          })),
        );
  const positionedTarget = Option.match(parsedTarget, {
    onNone: () => target,
    onSome: ({ path, line, column }) => [path, line, ...Option.toArray(column)].join(":"),
  });

  switch (editor.launchStyle) {
    case "direct-path":
      return [positionedTarget];
    case "goto":
      if (isDirectory) return ["--new-window", target];
      if (
        position !== undefined &&
        target.split(":").some((segment) => !Number.isNaN(Number(segment)))
      )
        return [target];
      return Option.isSome(parsedTarget) ? ["--goto", positionedTarget] : [target];
    case "line-column":
      return Option.match(parsedTarget, {
        onNone: () => [target],
        onSome: ({ path, line, column }) => [
          // Only positioned targets get the root: a folder target would open as a second project.
          ...(projectRoot === undefined ? [] : [projectRoot]),
          "--line",
          line,
          // JetBrains IDEs count `--column` from 0; targets count columns from 1.
          ...Option.match(column, {
            onNone: () => [],
            onSome: (value) => ["--column", String(Math.max(0, Number(value) - 1))],
          }),
          path,
        ],
      });
  }
}

function encodeUtf16LeBase64(input: string): string {
  const bytes = new Uint8Array(input.length * 2);
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    bytes[index * 2] = code & 0xff;
    bytes[index * 2 + 1] = code >>> 8;
  }
  return Base64.encode(bytes);
}

function escapePowerShellStringLiteral(input: string): string {
  return `'${input.replaceAll("'", "''")}'`;
}

function resolveWindowsRoot(env: NodeJS.ProcessEnv): string {
  return env.SYSTEMROOT || env.windir || String.raw`C:\Windows`;
}

function windowsFolderClass(parent: string): "Directory" | "Drive" {
  return /^[a-z]:\\$/i.test(parent) ? "Drive" : "Directory";
}

function resolvePowerShellPath(env: NodeJS.ProcessEnv = {}): string {
  return `${resolveWindowsRoot(env)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

function resolveWslPowerShellPath(): string {
  return "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
}

// WSL automount roots vary; resolve PowerShell via PATH to match launchEditor's availability check.
const WSL_POWERSHELL_COMMAND = "powershell.exe";

function shouldUseWindowsHostFromWsl(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = {},
): boolean {
  return (
    platform === "linux" &&
    (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) &&
    env.SSH_CONNECTION === undefined &&
    env.SSH_TTY === undefined &&
    env.container === undefined
  );
}

function resolveWindowsBrowserLaunch(
  target: string,
  command: string,
  detached: boolean,
): ProcessLaunch {
  const encodedCommand = encodeUtf16LeBase64(
    `$ProgressPreference = 'SilentlyContinue'; Start ${escapePowerShellStringLiteral(target)}`,
  );
  return {
    command,
    args: [...POWERSHELL_ARGUMENTS_PREFIX, encodedCommand],
    options: {
      detached,
      shell: false,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  };
}

function hasGraphicalLinuxSession(env: NodeJS.ProcessEnv): boolean {
  return [env.DISPLAY, env.WAYLAND_DISPLAY].some(
    (value) => value !== undefined && value.trim().length > 0,
  );
}

function fileManagerCommandForPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | undefined {
  switch (platform) {
    case "darwin":
      return "open";
    case "win32":
      return "explorer";
    default:
      if (shouldUseWindowsHostFromWsl(platform, env)) {
        return env.WSL_DISTRO_NAME?.trim() ? "explorer.exe" : undefined;
      }
      return hasGraphicalLinuxSession(env) ? "xdg-open" : undefined;
  }
}

// xdg-open needs an inode/directory handler or detached launches silently fail.
// Bound xdg-mime below discovery's timeout so a hung probe drops only the file manager.
const LINUX_DIRECTORY_HANDLER_PROBE_TIMEOUT = "2 seconds";

const hasUsableLinuxDirectoryHandler = Effect.fn("externalLauncher.hasUsableLinuxDirectoryHandler")(
  function* (
    env: NodeJS.ProcessEnv,
  ): Effect.fn.Return<
    boolean,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (!(yield* isCommandAvailable("xdg-mime", { env }))) {
      return false;
    }

    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // On desktops xdg-utils does not recognize, xdg-mime runs `xprop -root`, and a compositor
    // with on-demand Xwayland then starts an X server. The query only reads mimeapps.list.
    const { DISPLAY: _display, ...hostEnv } = yield* HostProcess.Environment;
    return yield* spawner
      .spawn(
        ChildProcess.make("xdg-mime", ["query", "default", "inode/directory"], {
          env: hostEnv,
          extendEnv: false,
          stdin: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.flatMap((handle) =>
          Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
            concurrency: "unbounded",
          }),
        ),
        Effect.map(([stdout, exitCode]) => exitCode === 0 && stdout.trim().length > 0),
        Effect.scoped,
        Effect.timeout(LINUX_DIRECTORY_HANDLER_PROBE_TIMEOUT),
        Effect.orElseSucceed(() => false),
      );
  },
);

const isUsableFileManagerCommand = Effect.fn("externalLauncher.isUsableFileManagerCommand")(
  function* (
    command: string,
    env: NodeJS.ProcessEnv,
  ): Effect.fn.Return<
    boolean,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (!(yield* isCommandAvailable(command, { env }))) {
      return false;
    }
    return command !== "xdg-open" || (yield* hasUsableLinuxDirectoryHandler(env));
  },
);

// WSL may lack Explorer on PATH or a distro name while WSLg still offers a Linux file manager.
const resolveUsableFileManagerCommand = Effect.fn(
  "externalLauncher.resolveUsableFileManagerCommand",
)(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  string | undefined,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const command = fileManagerCommandForPlatform(platform, env);
  if (command !== undefined && (yield* isUsableFileManagerCommand(command, env))) {
    return command;
  }
  if (
    shouldUseWindowsHostFromWsl(platform, env) &&
    hasGraphicalLinuxSession(env) &&
    (yield* isUsableFileManagerCommand("xdg-open", env))
  ) {
    return "xdg-open";
  }
  return undefined;
});

// Reveal uses PowerShell on Windows/WSL, so probe it separately from Explorer availability.
// Linux relies on the file-manager gate's handler probe; WSL re-probes because the gate may use Explorer.
const fileManagerRevealKindForPlatform = Effect.fn(
  "externalLauncher.fileManagerRevealKindForPlatform",
)(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  FileManagerRevealKind | undefined,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  if (platform === "darwin") return "finder";
  if (platform === "win32") {
    return (yield* isCommandAvailable(resolvePowerShellPath(env), { env }))
      ? "file-explorer"
      : undefined;
  }
  if (shouldUseWindowsHostFromWsl(platform, env)) {
    if (
      env.WSL_DISTRO_NAME?.trim() &&
      (yield* isCommandAvailable("explorer.exe", { env })) &&
      (yield* isCommandAvailable(WSL_POWERSHELL_COMMAND, { env }))
    ) {
      return "file-explorer";
    }
    return hasGraphicalLinuxSession(env) && (yield* isUsableFileManagerCommand("xdg-open", env))
      ? "files"
      : undefined;
  }
  return hasGraphicalLinuxSession(env) ? "files" : undefined;
});

function wslUncFallbackPath(target: string, distroName: string): string {
  const relativePath = target.replace(/^\/+/, "").replaceAll("/", "\\");
  return `\\\\wsl.localhost\\${distroName}${relativePath.length > 0 ? `\\${relativePath}` : ""}`;
}

const resolveWslFileManagerPath = Effect.fn("externalLauncher.resolveWslFileManagerPath")(
  function* (
    target: string,
    distroName: string,
  ): Effect.fn.Return<string, never, ChildProcessSpawner.ChildProcessSpawner> {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner
      .spawn(ChildProcess.make("wslpath", ["-w", target], { stdin: "ignore", stderr: "ignore" }))
      .pipe(
        Effect.flatMap((handle) =>
          Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
            concurrency: "unbounded",
          }),
        ),
        Effect.map(([stdout, exitCode]) => {
          const translated = stdout.replace(/\r?\n$/, "");
          return exitCode === 0 && translated.length > 0
            ? translated
            : wslUncFallbackPath(target, distroName);
        }),
        Effect.scoped,
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => wslUncFallbackPath(target, distroName)),
      );
  },
);

function buildBrowserLaunch(
  target: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = {},
): ProcessLaunch {
  if (platform === "darwin") {
    return {
      command: "open",
      args: [target],
      options: DETACHED_IGNORE_STDIO_OPTIONS,
    };
  }

  if (platform === "win32") {
    return resolveWindowsBrowserLaunch(
      target,
      resolvePowerShellPath(env),
      WINDOWS_POWERSHELL_DETACHED,
    );
  }

  if (shouldUseWindowsHostFromWsl(platform, env)) {
    return resolveWindowsBrowserLaunch(target, resolveWslPowerShellPath(), true);
  }

  return {
    command: "xdg-open",
    args: [target],
    options: DETACHED_IGNORE_STDIO_OPTIONS,
  };
}

const buildAvailableEditors = Effect.fn("externalLauncher.buildAvailableEditors")(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  ReadonlyArray<EditorId>,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const available: EditorId[] = [];

  for (const editor of EDITORS) {
    if (editor.commands === null) {
      if ((yield* resolveUsableFileManagerCommand(platform, env)) !== undefined) {
        available.push(editor.id);
      }
      continue;
    }

    const command = yield* resolveEditorCommand(editor, env);
    if (Option.isSome(command)) {
      available.push(editor.id);
    }
  }

  return available;
});

const resolveBrowserLaunch = Effect.fn("externalLauncher.resolveBrowserLaunch")(function* (
  target: string,
) {
  const platform = yield* HostProcess.Platform;
  const env = yield* readBrowserLaunchEnv;
  return buildBrowserLaunch(target, platform, env);
});

const resolveAvailableEditors = Effect.fn("externalLauncher.resolveAvailableEditors")(function* () {
  const platform = yield* HostProcess.Platform;
  const env = { ...(yield* readBrowserLaunchEnv), ...(yield* readCommandLookupEnv) };
  return yield* buildAvailableEditors(platform, env);
});

const resolveFileManagerRevealKind = Effect.fn("externalLauncher.resolveFileManagerRevealKind")(
  function* () {
    const platform = yield* HostProcess.Platform;
    const env = { ...(yield* readBrowserLaunchEnv), ...(yield* readCommandLookupEnv) };
    return yield* fileManagerRevealKindForPlatform(platform, env);
  },
);

// Shared scans must survive caller timeouts/disconnects; monotonic expiry prevents clock rollback extending stale entries.
const EDITOR_DISCOVERY_CACHE_TTL_NANOS = 60_000_000_000n;

interface EditorDiscoveryCacheEntry {
  readonly scan: Deferred.Deferred<ReadonlyArray<EditorId>>;
  readonly expiresAtNanos: bigint | undefined;
}

export class ExternalLauncher extends Context.Service<
  ExternalLauncher,
  {
    readonly resolveAvailableEditors: () => Effect.Effect<ReadonlyArray<EditorId>>;
    /** Requires file-manager in resolveAvailableEditors; Linux relies on its directory-handler probe. */
    readonly resolveFileManagerRevealKind: () => Effect.Effect<FileManagerRevealKind | undefined>;
    /** Settled variants wait for an expired value's refresh instead of answering stale. */
    readonly resolveSettledAvailableEditors: () => Effect.Effect<ReadonlyArray<EditorId>>;
    readonly resolveSettledFileManagerRevealKind: () => Effect.Effect<
      FileManagerRevealKind | undefined
    >;
    readonly launchBrowser: (target: string) => Effect.Effect<void, ExternalLauncherError>;
    readonly launchEditor: (input: LaunchEditorInput) => Effect.Effect<void, ExternalLauncherError>;
  }
>()("cox/process/externalLauncher") {}

const resolveEditorLaunch = Effect.fn("resolveEditorLaunch")(function* (
  input: LaunchEditorInput,
): Effect.fn.Return<
  EditorLaunch,
  ExternalLauncherError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const platform = yield* HostProcess.Platform;
  const env = { ...(yield* readBrowserLaunchEnv), ...(yield* readCommandLookupEnv) };
  yield* Effect.annotateCurrentSpan({
    "externalLauncher.editor": input.editor,
    "externalLauncher.cwd": input.cwd,
    "externalLauncher.platform": platform,
  });
  const editorDef = EDITORS.find((editor) => editor.id === input.editor);
  if (!editorDef) {
    return yield* new ExternalLauncherUnknownEditorError({ editor: input.editor });
  }

  if (editorDef.commands) {
    const { command, baseArgs } = Option.getOrElse(
      yield* resolveEditorCommand(editorDef, env),
      () => ({
        command: editorDef.commands[0],
        baseArgs: "baseArgs" in editorDef ? editorDef.baseArgs : [],
      }),
    );
    const fileSystem = yield* FileSystem.FileSystem;
    let position = input.position;
    if (editorDef.id === "zed" && position?.line !== undefined) {
      const positionedPath = [
        input.cwd,
        position.line,
        ...(position.column === undefined ? [] : [position.column]),
      ].join(":");
      if (
        /:\d+(?=:|$)/.test(input.cwd) ||
        (yield* fileSystem.exists(positionedPath).pipe(Effect.orElseSucceed(() => true)))
      )
        position = {};
    }
    const isDirectory =
      editorDef.launchStyle === "goto" &&
      (yield* fileSystem.stat(input.cwd).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ));
    return {
      editor: editorDef.id,
      target: input.cwd,
      command,
      args: [
        ...baseArgs,
        ...resolveCommandEditorArgs(editorDef, input.cwd, isDirectory, input.projectRoot, position),
      ],
    };
  }

  if (editorDef.id !== "file-manager") {
    return yield* new ExternalLauncherUnsupportedEditorError({ editor: input.editor });
  }

  const command = yield* resolveUsableFileManagerCommand(platform, env);
  if (command === undefined) {
    return yield* new ExternalLauncherUnsupportedEditorError({ editor: input.editor });
  }

  const hostTarget = yield* toWslDrivePath(input.cwd);
  const parsedTarget =
    input.position === undefined ? parseTargetPathAndPosition(hostTarget) : Option.none();
  const fileManagerTarget =
    Option.isSome(parsedTarget) &&
    !(yield* (yield* FileSystem.FileSystem)
      .exists(hostTarget)
      .pipe(Effect.orElseSucceed(() => true)))
      ? parsedTarget.value.path
      : hostTarget;
  if (input.reveal === true) {
    // Explorer answers /select of a missing path by opening its default folder, not the parent.
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(fileManagerTarget).pipe(Effect.orElseSucceed(() => true)))) {
      return yield* new ExternalLauncherRevealTargetMissingError({
        editor: editorDef.id,
        target: input.cwd,
      });
    }
    return yield* resolveFileManagerRevealLaunch(fileManagerTarget, platform, env, command);
  }

  return {
    editor: editorDef.id,
    target: fileManagerTarget,
    command,
    args:
      command === "explorer.exe" && env.WSL_DISTRO_NAME !== undefined
        ? [yield* resolveWslFileManagerPath(fileManagerTarget, env.WSL_DISTRO_NAME)]
        : platform === "win32"
          ? // Explorer interprets / as a switch and silently opens a fallback folder.
            [normalizeWindowsFileManagerPath(fileManagerTarget)]
          : [fileManagerTarget],
  };
});

// A replacement manager registers a default Directory shell verb; stock Windows
// uses "none". Explorer needs its /select argument passed verbatim through
// PowerShell because Node's argument quoting changes how Explorer parses it.
function buildFileManagerRevealPowerShellSource(target: string, parent: string): string {
  const literal = escapePowerShellStringLiteral(target);
  return `$ProgressPreference = 'SilentlyContinue'; $folderVerb = (Get-ItemProperty -LiteralPath 'Registry::HKEY_CLASSES_ROOT\\Directory\\shell' -ErrorAction SilentlyContinue).'(default)'; if ($folderVerb -and $folderVerb -ne 'none') { Invoke-Item -LiteralPath ${escapePowerShellStringLiteral(parent)} } else { Start-Process 'explorer.exe' -ArgumentList ('/select,"' + ${literal} + '"') }`;
}

function powerShellFileManagerLaunch(
  target: string,
  source: string,
  powershellCommand: string,
): EditorLaunch {
  return {
    editor: "file-manager",
    target,
    command: powershellCommand,
    args: [...POWERSHELL_ARGUMENTS_PREFIX, encodeUtf16LeBase64(source)],
  };
}

function normalizeWindowsFileManagerPath(target: string): string {
  return target.replaceAll("/", "\\");
}

const resolveFileManagerRevealLaunch = Effect.fn("resolveFileManagerRevealLaunch")(function* (
  target: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  command: string,
): Effect.fn.Return<
  EditorLaunch,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  if (platform === "darwin") {
    // `open -R` reports targets Finder cannot reveal only through its exit status.
    return {
      editor: "file-manager",
      target,
      command: "open",
      args: ["-R", target],
      waitForExit: true,
    };
  }

  if (platform === "win32") {
    const path = yield* Path.Path.pipe(Effect.provide(NodePath.layerWin32));
    const windowsTarget = normalizeWindowsFileManagerPath(target);
    return {
      ...powerShellFileManagerLaunch(
        target,
        buildFileManagerRevealPowerShellSource(windowsTarget, path.dirname(windowsTarget)),
        resolvePowerShellPath(env),
      ),
      detached: WINDOWS_POWERSHELL_DETACHED,
    };
  }

  if (
    command === "explorer.exe" &&
    shouldUseWindowsHostFromWsl(platform, env) &&
    env.WSL_DISTRO_NAME !== undefined
  ) {
    if (yield* isCommandAvailable(WSL_POWERSHELL_COMMAND, { env })) {
      const explorerTarget = yield* resolveWslFileManagerPath(target, env.WSL_DISTRO_NAME);
      // WSL names may contain quotes that Explorer's /select cannot encode.
      // Open the parent through the shell so replacement managers still apply.
      const path = yield* Path.Path;
      // .NET path parsing rejects characters that are legal in WSL filenames.
      const parent = yield* resolveWslFileManagerPath(path.dirname(target), env.WSL_DISTRO_NAME);
      const source = explorerTarget.includes('"')
        ? `Invoke-Item -LiteralPath ${escapePowerShellStringLiteral(parent)}`
        : buildFileManagerRevealPowerShellSource(explorerTarget, parent);
      return powerShellFileManagerLaunch(target, source, WSL_POWERSHELL_COMMAND);
    }
    if (hasGraphicalLinuxSession(env) && (yield* isUsableFileManagerCommand("xdg-open", env))) {
      const path = yield* Path.Path;
      return { editor: "file-manager", target, command: "xdg-open", args: [path.dirname(target)] };
    }
    const path = yield* Path.Path;
    return {
      editor: "file-manager",
      target,
      command: "explorer.exe",
      args: [yield* resolveWslFileManagerPath(path.dirname(target), env.WSL_DISTRO_NAME)],
    };
  }

  const path = yield* Path.Path;
  return { editor: "file-manager", target, command, args: [path.dirname(target)] };
});

const tryRevealLinuxItem = Effect.fn("externalLauncher.tryRevealLinuxItem")(
  function* (target: string) {
    const env = yield* readCommandLookupEnv;
    if (!(yield* isCommandAvailable("gdbus", { env }))) return false;

    const path = yield* Path.Path;
    const uri = yield* path.toFileUrl(target);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.FileManager1",
          "--object-path",
          "/org/freedesktop/FileManager1",
          "--method",
          "org.freedesktop.FileManager1.ShowItems",
          // File URLs percent-encode the double quotes and backslashes GVariant would interpret.
          `["${uri.href}"]`,
          "",
        ],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          // Timeout waits for scoped cleanup, even if the helper ignores SIGTERM.
          forceKillAfter: "1 second",
        },
      ),
    );
    return exitCode === 0;
  },
  Effect.timeout("2 seconds"),
  Effect.catchTags({
    BadArgument: () => Effect.succeed(false),
    PlatformError: () => Effect.succeed(false),
    TimeoutError: () => Effect.succeed(false),
  }),
);

const queryWindowsRegistryValue = Effect.fn("externalLauncher.queryWindowsRegistryValue")(
  function* (systemRoot: string, key: string, value: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(`${systemRoot}\\System32\\reg.exe`, ["query", key, ...value], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) return undefined;
    return /REG_(?:EXPAND_)?SZ[ \t]*(.*)$/m.exec(stdout)?.[1]?.trim();
  },
  Effect.scoped,
);

const EXPLORER_DELEGATE_EXECUTE = "{11dbb47c-a525-400b-9e80-a54615a090c0}";
const EXPLORER_COMMAND = /^\s*"?(?:[^"]*[\\/])?explorer\.exe(?:["\s]|$)/i;

type WindowsFolderHandlers = ReadonlyMap<string, "stock" | "replaced">;

// The same test the PowerShell reveal makes: a verb other than none whose handler is not Explorer.
const windowsFolderHandler = Effect.fn("externalLauncher.windowsFolderHandler")(function* (
  systemRoot: string,
  folderClass: string,
) {
  const key = `HKCR\\${folderClass}\\shell`;
  const verb = yield* queryWindowsRegistryValue(systemRoot, key, ["/ve"]);
  if (verb === undefined) return undefined;
  // Folder\shell has no default on stock Windows, which reg.exe prints as a localized
  // "(value not set)"; the PowerShell reveal treats that and an empty verb as stock too.
  if (/^(?:none|\(.*\))?$/i.test(verb)) return "stock";
  const command = `${key}\\${verb}\\command`;
  const [handler, delegate] = yield* Effect.all(
    [
      queryWindowsRegistryValue(systemRoot, command, ["/ve"]),
      queryWindowsRegistryValue(systemRoot, command, ["/v", "DelegateExecute"]),
    ],
    { concurrency: "unbounded" },
  );
  return delegate?.toLowerCase() === EXPLORER_DELEGATE_EXECUTE ||
    EXPLORER_COMMAND.test(handler ?? "")
    ? "stock"
    : "replaced";
});

// Stock Windows answers "none"; any other verb may be a replacement file manager. A class whose
// lookup failed is left out. Reading stdout is about 600 ms faster than spawner.string here.
const windowsFolderHandlers = Effect.fn("externalLauncher.windowsFolderHandlers")(
  function* () {
    const systemRoot = resolveWindowsRoot(yield* readBrowserLaunchEnv);
    const classes = ["Directory", "Drive", "Folder"];
    const handlers = yield* Effect.forEach(
      classes,
      (folderClass) => windowsFolderHandler(systemRoot, folderClass),
      { concurrency: "unbounded" },
    );
    return new Map(
      classes.flatMap((folderClass, index) => {
        const handler = handlers[index];
        return handler === undefined ? [] : [[folderClass, handler] as const];
      }),
    );
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed((): WindowsFolderHandlers => new Map()),
);

const isWindowsServiceSession = Effect.fn("externalLauncher.isWindowsServiceSession")(
  function* () {
    const systemRoot = resolveWindowsRoot(yield* readBrowserLaunchEnv);
    const output = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).string(
      ChildProcess.make(
        `${systemRoot}\\System32\\tasklist.exe`,
        ["/fi", `PID eq ${process.pid}`, "/fo", "csv", "/nh"],
        { stdin: "ignore", stderr: "ignore" },
      ),
    );
    return /^"[^"]*","\d+","[^"]*","0"/m.test(output);
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => false),
);

const launchEditor = Effect.fn("externalLauncher.launchEditor")(function* (
  input: LaunchEditorInput,
  folderHandlers: Effect.Effect<WindowsFolderHandlers>,
  serviceSession: Effect.Effect<boolean>,
  openFolder: WindowsShellOpen.WindowsFolderOpener,
) {
  const home = yield* HostProcess.HomeDirectory;
  const cwd = expandHomePath(input.cwd, home);
  const projectRoot =
    input.projectRoot === undefined ? undefined : expandHomePath(input.projectRoot, home);
  const launch = yield* resolveEditorLaunch({ ...input, cwd, projectRoot });
  if (input.editor === "file-manager" && input.reveal === true) {
    const platform = yield* HostProcess.Platform;
    if (
      platform === "linux" &&
      launch.command === "xdg-open" &&
      (yield* tryRevealLinuxItem(launch.target))
    ) {
      return;
    }
    if (platform === "win32") {
      if (yield* serviceSession) {
        return yield* new ExternalLauncherNoDesktopSessionError({
          editor: "file-manager",
          target: launch.target,
        });
      }
      // Mirror the PowerShell reveal: Folder plus the class of the folder being opened.
      const handlers = yield* folderHandlers;
      const path = yield* Path.Path.pipe(Effect.provide(NodePath.layerWin32));
      const parent = path.dirname(normalizeWindowsFileManagerPath(launch.target));
      const folder = handlers.get("Folder");
      const ownClass = handlers.get(windowsFolderClass(parent));
      if (folder === "stock" && ownClass === "stock") {
        const name = escapePowerShellStringLiteral(
          path.basename(normalizeWindowsFileManagerPath(launch.target)),
        );
        const parentPath = escapePowerShellStringLiteral(parent);
        const source = [
          "$shell = New-Object -ComObject Shell.Application",
          `$shell.Open(${parentPath})`,
          `for ($i = 0; $i -lt 40; $i++) { foreach ($window in $shell.Windows()) { if ($window.Document.Folder.Self.Path -eq ${parentPath}) { $window.Document.SelectItem($window.Document.Folder.ParseName(${name}), 29); return } }; Start-Sleep -Milliseconds 50 }`,
        ].join("; ");
        return yield* launchEditorProcess({
          ...launch,
          args: powerShellFileManagerLaunch(launch.target, source, launch.command).args,
        });
      }
      // A replacement manager opens the parent like the PowerShell reveal's Invoke-Item, without
      // paying PowerShell's startup on every reveal.
      if (folder === "replaced" || ownClass === "replaced") {
        const opened = yield* Effect.promise(() => openFolder(parent));
        if (opened === "opened") return;
        // A late open may still finish; the PowerShell reveal too could open the folder twice.
        if (opened === "timed-out") {
          return yield* Effect.logWarning("Opening the folder in the file manager timed out", {
            path: parent,
          });
        }
      }
    }
  }
  yield* launchEditorProcess(launch);
});

const GRAPHICAL_SESSION_ENV_KEYS: ReadonlySet<string> = new Set([
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
]);

// The user manager's environment over D-Bus. `systemctl show-environment` would
// shell-quote values with spaces as $'...', while this JSON carries them raw.
const decodeManagerEnvironment = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Array(Schema.String) })),
);

// Boot services miss the desktop environment imported later into the systemd user manager.
const readGraphicalSessionEnv = Effect.fn("externalLauncher.readGraphicalSessionEnv")(
  function* () {
    const hostEnv = yield* HostProcess.Environment;
    if ((yield* HostProcess.Platform) !== "linux" || hasGraphicalLinuxSession(hostEnv)) {
      return {};
    }
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner.string(
      ChildProcess.make(
        "busctl",
        [
          "--user",
          "--json=short",
          "get-property",
          "org.freedesktop.systemd1",
          "/org/freedesktop/systemd1",
          "org.freedesktop.systemd1.Manager",
          "Environment",
        ],
        { stdin: "ignore", stderr: "ignore" },
      ),
    );
    const { data } = yield* decodeManagerEnvironment(output);
    return Object.fromEntries(
      data.flatMap((line) => {
        const separator = line.indexOf("=");
        const key = line.slice(0, separator);
        return separator > 0 && GRAPHICAL_SESSION_ENV_KEYS.has(key)
          ? [[key, line.slice(separator + 1)]]
          : [];
      }),
    );
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed((): NodeJS.ProcessEnv => ({})),
);

const launchProcess = Effect.fn("externalLauncher.launchProcess")(function* (
  launch: ProcessLaunch,
  onError: (cause: unknown) => ExternalLauncherError,
): Effect.fn.Return<void, ExternalLauncherError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Inherited ELECTRON_RUN_AS_NODE would make Electron apps opened by this launcher run as Node and exit.
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = yield* HostProcess.Environment;
  const command = ChildProcess.make(launch.command, launch.args, {
    ...launch.options,
    env: { ...stripAppImageRuntimeEnv(env), ...launch.options.env },
    extendEnv: false,
  });

  if (launch.waitForExit) {
    const exitCode = yield* spawner.exitCode(command).pipe(
      Effect.mapError(onError),
      Effect.catchDefect((cause) => Effect.fail(onError(cause))),
    );
    if (exitCode !== 0) {
      return yield* onError(new Error(`${launch.command} exited with status ${exitCode}`));
    }
    return;
  }

  yield* spawner.spawn(command).pipe(
    Effect.flatMap((handle) => handle.unref),
    Effect.asVoid,
    Effect.scoped,
    Effect.mapError(onError),
    // Node throws a missing command's ENOTDIR (PATH ending in a file) synchronously, as a defect.
    Effect.catchDefect((cause) => Effect.fail(onError(cause))),
  );
});

const launchBrowser = Effect.fn("externalLauncher.launchBrowser")(function* (
  target: string,
): Effect.fn.Return<void, ExternalLauncherError, ChildProcessSpawner.ChildProcessSpawner> {
  const launch = yield* resolveBrowserLaunch(target);
  return yield* launchProcess(
    launch,
    (cause) =>
      new ExternalLauncherBrowserSpawnError({
        target,
        command: launch.command,
        args: launch.args,
        cause,
      }),
  );
});

const launchEditorProcess = Effect.fn("externalLauncher.launchEditorProcess")(function* (
  launch: EditorLaunch,
): Effect.fn.Return<
  void,
  ExternalLauncherError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const env = yield* readCommandLookupEnv;
  if (!(yield* isCommandAvailable(launch.command, { env }))) {
    return yield* new ExternalLauncherCommandNotFoundError({
      editor: launch.editor,
      command: launch.command,
    });
  }

  const spawnCommand = yield* resolveSpawnCommand(launch.command, launch.args, { env });
  if (spawnCommand.shell && launch.args.some((arg) => WINDOWS_SHIM_UNSAFE_ARG_PATTERN.test(arg))) {
    return yield* new ExternalLauncherUnsupportedTargetError({ editor: launch.editor });
  }
  yield* launchProcess(
    {
      command: spawnCommand.command,
      args: spawnCommand.args,
      waitForExit: launch.waitForExit ?? false,
      options: {
        detached: launch.detached ?? true,
        shell: spawnCommand.shell,
        env: yield* readGraphicalSessionEnv(),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    },
    (cause) =>
      new ExternalLauncherEditorSpawnError({
        editor: launch.editor,
        target: launch.target,
        command: spawnCommand.command,
        args: spawnCommand.args,
        cause,
      }),
  );
});

/** @public */
export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const provideCommandResolutionServices = <A, E, R>(
    effect: Effect.Effect<A, E, R | FileSystem.FileSystem | Path.Path>,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const scope = yield* Scope.Scope;
  const makeStaleWhileRevalidate = Effect.fnUntraced(function* <A>(probe: Effect.Effect<A>) {
    interface CacheState {
      readonly settled: Option.Option<A>;
      readonly scan: Deferred.Deferred<A> | undefined;
      readonly expiresAtNanos: bigint | undefined;
    }
    const cache = yield* Ref.make<CacheState>({
      settled: Option.none(),
      scan: undefined,
      expiresAtNanos: undefined,
    });
    const startScan = (scan: Deferred.Deferred<A>) =>
      probe.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const expiresAtNanos =
              (yield* Clock.monotonicTimeNanos) + EDITOR_DISCOVERY_CACHE_TTL_NANOS;
            yield* Ref.update(cache, (current) =>
              current.scan !== scan
                ? current
                : Exit.isSuccess(exit)
                  ? { settled: Option.some(exit.value), scan: undefined, expiresAtNanos }
                  : { ...current, scan: undefined },
            );
            yield* Deferred.done(scan, exit);
          }),
        ),
        Effect.interruptible,
        Effect.forkIn(scope),
      );
    const acquire = Effect.fnUntraced(
      function* (allowStale: boolean) {
        const nowNanos = yield* Clock.monotonicTimeNanos;
        const [result, scanToStart] = yield* Ref.modify(
          cache,
          (
            current,
          ): [
            [
              (
                | { readonly _tag: "value"; readonly value: A }
                | { readonly _tag: "wait"; readonly scan: Deferred.Deferred<A> }
              ),
              Deferred.Deferred<A> | undefined,
            ],
            CacheState,
          ] => {
            const fresh =
              Option.isSome(current.settled) &&
              current.expiresAtNanos !== undefined &&
              current.expiresAtNanos > nowNanos;
            if (fresh) {
              return [[{ _tag: "value", value: current.settled.value }, undefined], current];
            }
            const scan = current.scan ?? Deferred.makeUnsafe<A>();
            const started = current.scan === undefined ? scan : undefined;
            const next = current.scan === undefined ? { ...current, scan } : current;
            if (allowStale && Option.isSome(current.settled)) {
              return [[{ _tag: "value", value: current.settled.value }, started], next];
            }
            return [[{ _tag: "wait", scan }, started], next];
          },
        );
        if (scanToStart !== undefined) {
          yield* startScan(scanToStart);
        }
        return result;
      },
      Effect.uninterruptible,
      Effect.flatMap((result) =>
        result._tag === "value" ? Effect.succeed(result.value) : Deferred.await(result.scan),
      ),
    );
    return {
      read: acquire(true),
      settled: acquire(false),
    };
  });

  const cachedAvailableEditors = yield* makeStaleWhileRevalidate(
    provideCommandResolutionServices(resolveAvailableEditors()).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
  const cachedFileManagerRevealKind = yield* makeStaleWhileRevalidate(
    provideCommandResolutionServices(resolveFileManagerRevealKind()).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
  const { read: cachedWindowsFolderHandlers } = yield* makeStaleWhileRevalidate(
    windowsFolderHandlers().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );

  const cachedWindowsServiceSession = yield* Effect.cached(
    isWindowsServiceSession().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );

  const openFolder =
    (yield* WindowsShellOpen.Opener) ??
    (yield* Effect.acquireRelease(
      Effect.all({
        executable: HostProcess.ExecutablePath,
        isExecutable: HostProcess.IsExecutable,
        environment: HostProcess.Environment,
      }).pipe(Effect.map(WindowsShellOpen.makeWorkerOpener)),
      (opener) => Effect.sync(opener.close),
    )).open;

  // Forwarders retain the underlying launcher and discovery spans.
  return ExternalLauncher.of({
    resolveAvailableEditors: Effect.fnUntraced(function* () {
      return yield* cachedAvailableEditors.read;
    }),
    resolveSettledAvailableEditors: Effect.fnUntraced(function* () {
      return yield* cachedAvailableEditors.settled;
    }),
    resolveFileManagerRevealKind: Effect.fnUntraced(function* () {
      return yield* cachedFileManagerRevealKind.read;
    }),
    resolveSettledFileManagerRevealKind: Effect.fnUntraced(function* () {
      return yield* cachedFileManagerRevealKind.settled;
    }),
    launchBrowser: Effect.fnUntraced(
      function* (target) {
        return yield* launchBrowser(target);
      },
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
    launchEditor: Effect.fnUntraced(
      function* (input) {
        return yield* provideCommandResolutionServices(
          launchEditor(input, cachedWindowsFolderHandlers, cachedWindowsServiceSession, openFolder),
        );
      },
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  });
});

export const layer = Layer.effect(ExternalLauncher, make);
