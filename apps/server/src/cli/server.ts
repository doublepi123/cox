import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as ServerConfig from "../config.ts";
import { PosixProbeTimeoutStart, readPosixPath, StartupPosixPath } from "../os-jank.ts";
import {
  type CliServerFlags,
  normalizeServerCwdArgument,
  resolveServerConfig,
  sharedServerCommandFlags,
} from "./config.ts";
import { markServerRunning } from "./serverStop.ts";

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

// Untraced: a span that lasts the whole process would parent everything the server does.
const runServerCommand = Effect.fnUntraced(function* (
  flags: CliServerFlags,
  options?: {
    readonly startupPresentation?: ServerConfig.StartupPresentation;
    readonly forceAutoBootstrapProjectFromCwd?: boolean;
    readonly rejectRunningServer?: boolean;
  },
) {
  // First: a supervisor can also stop the server while it is still starting.
  yield* markServerRunning;
  const loaded = yield* Deferred.make<void>();
  const probe = yield* readPosixPath().pipe(
    Effect.provideService(PosixProbeTimeoutStart, Deferred.await(loaded)),
    Effect.forkScoped({ startImmediately: true }),
  );
  const [{ runServer }, DatabaseMaintenance, DatabaseStorage] = yield* Effect.all(
    [
      Effect.promise(() => import("../server.ts")),
      Effect.promise(() => import("../persistence/DatabaseMaintenance.ts")),
      Effect.promise(() => import("../persistence/DatabaseStorage.ts")),
    ],
    { concurrency: "unbounded" },
  );
  yield* Deferred.succeed(loaded, undefined);
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveServerConfig(flags, logLevel, options);
  // Stored project roots are trimmed, so bootstrapping here could open a sibling instead.
  if (config.autoBootstrapProjectFromCwd && config.cwd !== config.cwd.trimEnd()) {
    return yield* new CliError.UserError({
      cause:
        "Project paths cannot end in whitespace. Rename the folder or start Cox from another directory.",
    });
  }
  const initialRun = runServer.pipe(Effect.provideService(StartupPosixPath, Fiber.join(probe)));
  if (config.port === 0) {
    return yield* initialRun.pipe(Effect.provideService(ServerConfig.ServerConfig, config));
  }
  let launch = config;
  const restart = Effect.sync(() => {
    launch = { ...config, noBrowser: true, autoBootstrapProjectFromCwd: false };
  });
  return yield* DatabaseMaintenance.withReclaimOnExit(
    config,
    Effect.suspend(() =>
      (launch === config ? initialRun : runServer).pipe(
        Effect.provideService(ServerConfig.ServerConfig, launch),
        Effect.provideService(DatabaseStorage.ServerRestart, restart),
      ),
    ),
  ).pipe(Effect.forever);
}, Effect.scoped);
export const runDefaultServerCommand = Effect.fnUntraced(function* (flags: CliServerFlags) {
  if (Option.isSome(flags.cwd)) {
    const cwd = yield* normalizeServerCwdArgument(flags.cwd.value);
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const explicitPath =
      cwd === "." ||
      cwd === ".." ||
      cwd === "~" ||
      /[/\\]/.test(cwd) ||
      (platform === "win32" && /^[a-z]:/i.test(cwd));
    if (!explicitPath && (!(yield* fs.exists(cwd)) || (yield* fs.stat(cwd)).type !== "Directory")) {
      return yield* new CliError.UserError({
        cause: cwd,
        userMessage: `Unknown command ${yield* encodeCommand(cwd)}. Use "cox --help" for commands or an explicit path such as "cox ./my-project" for a new directory.`,
      });
    }
  }
  return yield* runServerCommand(flags, { rejectRunningServer: true });
});

export const startCommand = Command.make("start", { ...sharedServerCommandFlags }).pipe(
  Command.withDescription("Same as `cox`."),
  Command.unlisted,
  Command.withHandler((flags) => runServerCommand(flags, { rejectRunningServer: true })),
);

export const serveCommand = Command.make("serve", { ...sharedServerCommandFlags }).pipe(
  Command.withShortDescription("Run Cox in this terminal, with no browser."),
  Command.withDescription(
    "Run Cox on loopback in this terminal without opening a browser, and print local authentication details.",
  ),
  Command.withHandler((flags) =>
    runServerCommand(flags, {
      startupPresentation: "headless",
      forceAutoBootstrapProjectFromCwd: false,
    }),
  ),
);
