import { ProviderDriverKind, type RuntimeMode } from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import * as ChildProcess from "effect/process/ChildProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { CursorCliSettings } from "../settings.ts";

export const CURSOR_CLI_DRIVER_KIND = ProviderDriverKind.make("cursorCli");
export const CURSOR_CLI_DEFAULT_COMMAND = "grok";
export const CURSOR_CLI_DEFAULT_MODEL = "default";
export const CURSOR_CLI_DOCUMENTATION_URL = "https://docs.grok.com/build/overview";

export const CURSOR_CLI_SUPPORTED_RUNTIME_MODES = [
  "approval-required",
  "auto",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;

export const CURSOR_CLI_CLIENT_CAPABILITIES_META = {
  parameterizedModelPicker: true,
} as const;

export const CURSOR_CLI_CLIENT_CAPABILITIES = {
  _meta: CURSOR_CLI_CLIENT_CAPABILITIES_META,
} satisfies NonNullable<EffectAcpSchema.InitializeRequest["clientCapabilities"]>;

export type CursorCliLaunchSettings = Pick<CursorCliSettings, "binaryPath" | "apiEndpoint">;

export function cursorCliLaunchRuntimeMode(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
): RuntimeMode {
  return runtimePolicy.approvalPolicy === undefined && runtimePolicy.sandboxPolicy === undefined
    ? runtimePolicy.runtimeMode
    : "approval-required";
}

export function cursorCliCommand(settings: Pick<CursorCliSettings, "binaryPath">): string {
  return settings.binaryPath || CURSOR_CLI_DEFAULT_COMMAND;
}

// Preserve old Cursor settings on disk but never forward the old endpoint or credentials
// to a different client. The current CLI supports explicitly configured GROK_* / XAI_* values.
export function grokBuildEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const filtered = { ...environment };
  // Windows environment names are case-insensitive.
  for (const name of Object.keys(filtered)) {
    if (
      [
        "CURSOR_API_KEY",
        "CURSOR_API_ENDPOINT",
        "CURSOR_AUTH_TOKEN",
        "CURSOR_ACCESS_TOKEN",
        "GROK_AUTH",
        "GROK_AUTO_UPDATE",
        "GROK_DISABLE_AUTOUPDATER",
      ].includes(name.toUpperCase())
    )
      delete filtered[name];
  }
  return { ...filtered, GROK_DISABLE_AUTOUPDATER: "1", NO_COLOR: "1", NO_OPEN_BROWSER: "1" };
}

export function isGrokBuild2Version(version: string | undefined | null): version is string {
  return /^2\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version ?? "");
}

export function cursorCliAcpArgs(
  _legacySettings: Pick<CursorCliSettings, "apiEndpoint">,
  runtimeMode?: RuntimeMode,
): ReadonlyArray<string> {
  // Pass an explicit supervised default rather than inheriting always-approve from config.
  const mode =
    runtimeMode === "full-access"
      ? "bypassPermissions"
      : runtimeMode === "auto"
        ? "auto"
        : "default";
  return ["--permission-mode", mode, "agent", "stdio"];
}

export const probeGrokBuildVersion = Effect.fn("probeGrokBuildVersion")(function* (
  command: string,
  environment: NodeJS.ProcessEnv,
) {
  const spawn = yield* resolveSpawnCommand(command, ["--version"], { env: environment });
  const output = yield* spawnAndCollect(
    command,
    ChildProcess.make(spawn.command, spawn.args, {
      env: environment,
      shell: spawn.shell,
      stdin: "ignore",
    }),
  );
  if (output.code !== 0) return undefined;
  const match = /^grok\s+(2\.\d+\.\d+(?:-[\w.-]+)?)(?=\s|$)/mu.exec(output.stdout);
  return match?.[1];
});

export function resolveCursorCliModelId(model: string | null | undefined): string {
  const trimmed = model?.trim();
  if (!trimmed || trimmed === "auto") return CURSOR_CLI_DEFAULT_MODEL;
  const bracket = trimmed.indexOf("[");
  return bracket === -1 ? trimmed : trimmed.slice(0, bracket);
}

export function explainGrokBuildResumeFailure(
  error: EffectAcpErrors.AcpError,
): EffectAcpErrors.AcpError {
  if (error._tag !== "AcpRequestError") return error;
  const isResumeMethod = error.method === "session/load" || error.method === "session/resume";
  const nativeCode =
    typeof error.data === "object" && error.data !== null && "code" in error.data
      ? error.data.code
      : undefined;
  const notSupported =
    error.code === -32601 &&
    (isResumeMethod ||
      error.errorMessage === "ACP agent does not advertise session/load or session/resume support");
  if (!(isResumeMethod && nativeCode === "FS_NOT_FOUND") && !notSupported) return error;
  return new EffectAcpErrors.AcpRequestError({
    ...error,
    errorMessage:
      "Grok Build could not restore the previous CLI session. The Cox conversation is still available. Start a new Grok Build session using that context.",
  });
}

interface CursorCliAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn" | "clientCapabilities"
> {
  readonly settings: CursorCliLaunchSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly runtimeMode?: RuntimeMode;
  readonly clientCapabilities?: EffectAcpSchema.InitializeRequest["clientCapabilities"];
}

export const makeCursorCliAcpRuntime = Effect.fn("makeCursorCliAcpRuntime")(function* (
  input: CursorCliAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  const { settings, environment, runtimeMode, clientCapabilities, ...runtimeOptions } = input;
  const env = grokBuildEnvironment(environment);
  const command = cursorCliCommand(settings);
  const version = yield* probeGrokBuildVersion(command, env).pipe(
    Effect.timeoutOption("10 seconds"),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(version) || version.value === undefined) {
    return yield* new EffectAcpErrors.AcpTransportError({
      detail: "Grok Build 2.x is required. Install or update it under Settings → Providers.",
      cause: version,
    });
  }
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      spawn: {
        command,
        args: [...cursorCliAcpArgs(settings, runtimeMode)],
        cwd: input.cwd,
        env,
      },
      // Never let a signed-out process select its interactive grok.com login method.
      authMethodId: env.XAI_API_KEY?.trim() ? "xai.api_key" : "cached_token",
      clientCapabilities: {
        ...clientCapabilities,
        _meta: { ...clientCapabilities?._meta, ...CURSOR_CLI_CLIENT_CAPABILITIES_META },
      },
    }),
  );
  const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(context),
  );
  return {
    ...runtime,
    start: () =>
      input.resumeSessionId === undefined
        ? runtime.start()
        : runtime.start().pipe(Effect.mapError(explainGrokBuildResumeFailure)),
    loadSession: (...args) =>
      runtime.loadSession(...args).pipe(Effect.mapError(explainGrokBuildResumeFailure)),
    resumeSession: (...args) =>
      runtime.resumeSession(...args).pipe(Effect.mapError(explainGrokBuildResumeFailure)),
  };
});
