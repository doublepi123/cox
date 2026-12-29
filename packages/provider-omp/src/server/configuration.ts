import type { OmpSettings } from "../settings.ts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { PiRpcError } from "@t3tools/provider-pi/server";

import { OMP_MINIMUM_VERSION } from "./compatibility.ts";
import { ompDisabledProviders } from "./discovery.ts";
import { makeOmpRpcConnection } from "./runtime.ts";
import {
  acquireOmpConfigOverlay,
  acquireOmpDiscoveryOverlay,
  ensureOmpPrivateDirectory,
  validateOmpConfigSettings,
} from "./overlay.ts";

export { OMP_INSTALL_SPEC, OMP_MINIMUM_VERSION, isSupportedOmpVersion } from "./compatibility.ts";
export const OMP_VERSION = OMP_MINIMUM_VERSION;
export const OMP_BUN_VERSION = "1.4.4";
const CONFIG_VERSION_PROBE_TIMEOUT = Duration.seconds(4);
const cliVersion = Symbol("ompCliVersion");
type PreparedSettings = OmpSettings & { readonly [cliVersion]?: string | null };

const API_KEY_VARIABLES: Readonly<Record<string, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  mistral: "MISTRAL_API_KEY",
  groq: "GROQ_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  xai: "XAI_API_KEY",
  "github-copilot": "COPILOT_GITHUB_TOKEN",
  "kimi-code": "KIMI_API_KEY",
  "kimi-code-global": "KIMI_CODE_GLOBAL_API_KEY",
  moonshot: "MOONSHOT_API_KEY",
  huggingface: "HF_TOKEN",
  "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
  zai: "ZAI_API_KEY",
  minimax: "MINIMAX_API_KEY",
  subq: "SUBQ_API_KEY",
  sarvam: "SARVAM_API_KEY",
  neuralwatt: "NEURALWATT_API_KEY",
  "fireworks-nexus": "FIREWORKS_NEXUS_API_KEY",
  "stepfun-cn": "STEPFUN_CN_API_KEY",
  "stepfun-plan": "STEPFUN_PLAN_API_KEY",
  "stepfun-plan-cn": "STEPFUN_PLAN_CN_API_KEY",
};

function modelProvider(settings: OmpSettings): string | undefined {
  return settings.provider?.trim() || settings.model?.split("/")[0];
}

export function ompApiKeyVariable(settings: OmpSettings): string | undefined {
  return API_KEY_VARIABLES[modelProvider(settings) ?? ""];
}

function needsStepFunVersion(settings: OmpSettings): boolean {
  return /^stepfun-(?:cn|plan|plan-cn)$/.test(modelProvider(settings) ?? "");
}

function supportsCredentials(settings: PreparedSettings, version = settings[cliVersion]) {
  return (
    !needsStepFunVersion(settings) ||
    (version != null &&
      parseSemver(version) !== null &&
      compareSemverVersions(version, "19.8.16") >= 0)
  );
}

export function ompEnvironment(
  settings: PreparedSettings,
  environment: NodeJS.ProcessEnv,
  version = settings[cliVersion],
): NodeJS.ProcessEnv {
  const variable = supportsCredentials(settings, version) ? ompApiKeyVariable(settings) : undefined;
  return {
    ...environment,
    ...(settings.agentDir?.trim() ? { PI_CODING_AGENT_DIR: settings.agentDir.trim() } : {}),
    ...(settings.apiKey?.trim() && variable ? { [variable]: settings.apiKey.trim() } : {}),
  };
}

const RESERVED_OMP_LAUNCH_ARGUMENTS = new Set([
  "--approval-mode",
  "--auto-approve",
  "--continue",
  "-c",
  "--cwd",
  "--export",
  "--fork",
  "--help",
  "-h",
  "--mode",
  "--no-session",
  "--no-tools",
  "--no-ui",
  "--plan",
  "--plan-yolo",
  "--print",
  "--print-thoughts",
  "--restore",
  "--resume",
  "-r",
  "--session",
  "--session-id",
  "--version",
  "-v",
  "--yolo",
]);

const OMP_ARGUMENTS_WITH_VALUES = new Set([
  "--add-dir",
  "--api-key",
  "--append-system-prompt",
  "--approval-mode",
  "--config",
  "--cwd",
  "--extension",
  "-e",
  "--fork",
  "--goal",
  "--hook",
  "--max-cost",
  "--max-fps",
  "--max-time",
  "--mode",
  "--model",
  "--models",
  "--motion",
  "--plan",
  "--plan-yolo-into",
  "--plugin-dir",
  "--prewalk-into",
  "--prompt-cache-key",
  "--provider",
  "--provider-session-id",
  "--service-tier",
  "--session-dir",
  "--skills",
  "--smol",
  "--slow",
  "--spinner-interval",
  "--system-prompt",
  "--system-prompt-template",
  "--thinking",
  "--tools",
  "--trusted-extension",
  "--warn-cost",
]);

const OMP_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--allow-home",
  "--advisor",
  "--auto-approve",
  "--continue",
  "--external-thinking",
  "--from-claude",
  "--from-codex",
  "--help",
  "--hide-thinking",
  "--no-context-files",
  "--no-extensions",
  "--no-judge",
  "--no-lsp",
  "--no-prewalk",
  "--no-pty",
  "--no-rules",
  "--no-session",
  "--no-skills",
  "--no-spotlight",
  "--no-title",
  "--no-tools",
  "--no-ui",
  "--offline",
  "--plan-yolo",
  "--prewalk",
  "--print",
  "--print-thoughts",
  "--version",
  "--wait-async",
  "--yolo",
]);

const PI_ONLY_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--no-builtin-tools",
  "-nbt",
  "--no-prompt-templates",
  "-np",
  "--no-themes",
  "-nt",
]);

const PI_ONLY_ARGUMENTS_WITH_VALUES = new Set(["--permission-preset"]);

export type OmpLaunchArgsResolution =
  | { readonly ok: true; readonly args: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

function reservedOmpArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_OMP_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith("--") && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function piOnlyArgument(arg: string): string | undefined {
  if (PI_ONLY_ARGUMENTS_WITHOUT_VALUES.has(arg)) return arg;
  for (const reserved of PI_ONLY_ARGUMENTS_WITH_VALUES) {
    if (arg === reserved || arg.startsWith(`${reserved}=`)) return reserved;
  }
  return undefined;
}

function normalizeOmpEqualsArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return option !== "--config" && OMP_ARGUMENTS_WITH_VALUES.has(option)
      ? [option, arg.slice(equalsIndex + 1)]
      : [arg];
  });
}

export function resolveOmpLaunchArgs(launchArgs: string): OmpLaunchArgsResolution {
  const args = normalizeOmpEqualsArguments(tokenizeCliArgs(launchArgs));
  let hasProvider = false;
  let hasModel = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedOmpArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Oh My Pi launch argument '${reserved}' is controlled by Cox and cannot be overridden.`,
      };
    }
    const piOnly = piOnlyArgument(arg);
    if (piOnly !== undefined) {
      return {
        ok: false,
        message: `Oh My Pi does not support Pi launch argument '${piOnly}'. Remove it, or configure the equivalent in Oh My Pi settings.`,
      };
    }
    if (arg === "--") {
      return {
        ok: false,
        message: "Oh My Pi launch arguments cannot include positional prompts.",
      };
    }
    if (OMP_ARGUMENTS_WITH_VALUES.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, message: `Oh My Pi launch argument '${arg}' requires a value.` };
      }
      if (arg === "--provider") hasProvider = true;
      if (arg === "--model") hasModel = true;
      index += 1;
      continue;
    }
    if (OMP_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith("--") && arg.includes("="))) {
      continue;
    }
    if (arg.startsWith("--")) {
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith("-") &&
        !args[index + 1]!.startsWith("@")
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return {
        ok: false,
        message: `Oh My Pi launch argument '${arg}' is not supported by Cox.`,
      };
    }
    return {
      ok: false,
      message: `Oh My Pi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  if (hasProvider && !hasModel) {
    return {
      ok: false,
      message: "Oh My Pi launch argument '--provider' requires '--model'.",
    };
  }
  return { ok: true, args };
}

export function configuredOmpLaunchArgs(settings: PreparedSettings): OmpLaunchArgsResolution {
  const resolved = resolveOmpLaunchArgs(settings.launchArgs);
  if (!resolved.ok) return resolved;
  const invalid = validateOmpConfigSettings(settings);
  if (invalid !== undefined) return { ok: false, message: invalid };
  if (!supportsCredentials(settings)) {
    return { ok: false, message: "This StepFun provider requires Oh My Pi 19.8.16 or newer." };
  }
  if (settings.apiKey?.trim() && !ompApiKeyVariable(settings))
    return {
      ok: false,
      message:
        "Select a supported Oh My Pi model provider before adding an API key. For custom providers, configure credentials in Oh My Pi's models.yml or provider environment.",
    };
  return {
    ok: true,
    args: [
      ...resolved.args,
      ...(settings.model?.trim()
        ? [
            ...(settings.provider?.trim() ? ["--provider", settings.provider.trim()] : []),
            "--model",
            settings.model.trim(),
          ]
        : []),
    ],
  };
}

export function ompInstanceDirectory(baseDir: string, instanceId: string, path: Path.Path): string {
  return path.join(
    baseDir,
    "providers",
    "omp",
    instanceId === "." || instanceId === ".."
      ? instanceId.replaceAll(".", "%2E")
      : encodeURIComponent(instanceId),
  );
}

export const prepareOmpConfiguration = Effect.fn("prepareOmpConfiguration")(function* (
  settings: OmpSettings,
  environment: NodeJS.ProcessEnv,
  baseDir: string,
  instanceId: string,
  isBaseDirShared: Effect.Effect<boolean> = Effect.succeed(false),
  version?: string | null,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* Effect.try(() => {
    if (!instanceId.trim()) throw new Error("Oh My Pi requires a Cox instance ID.");
    const invalid = validateOmpConfigSettings(settings);
    if (invalid !== undefined) throw new Error(invalid);
  });
  const instanceDirectory = ompInstanceDirectory(baseDir, instanceId, path);
  const agentDir = settings.agentDir?.trim() || path.join(instanceDirectory, "agent");
  const configured: OmpSettings = {
    ...settings,
    agentDir,
    sessionDir: settings.sessionDir?.trim() || path.join(agentDir, "sessions"),
  };
  const needsVersion =
    configured.thinkingTitles !== undefined ||
    configured.taskCapEffortAtParent !== undefined ||
    needsStepFunVersion(configured);
  const resolvedVersion =
    version !== undefined
      ? version
      : needsVersion && configured.enabled
        ? yield* Effect.gen(function* () {
            const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
            if (Option.isNone(spawner)) return null;
            return yield* Effect.tryPromise(() => import("./status.ts")).pipe(
              Effect.flatMap(({ probeOmpVersion }) =>
                probeOmpVersion(configured, environment).pipe(
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
                ),
              ),
              Effect.timeout(CONFIG_VERSION_PROBE_TIMEOUT),
              Effect.orElseSucceed(() => null),
            );
          })
        : null;
  const prepared: PreparedSettings = { ...configured, [cliVersion]: resolvedVersion };
  const scoped = ompEnvironment(prepared, environment);
  yield* ensureOmpPrivateDirectory(instanceDirectory, "Oh My Pi instance directory");
  yield* fs.makeDirectory(agentDir, { recursive: true });
  const configOverlayPath = yield* acquireOmpConfigOverlay(
    configured,
    instanceDirectory,
    path,
    isBaseDirShared,
    resolvedVersion,
  );
  const connect: typeof makeOmpRpcConnection = (options, runtime) =>
    Effect.gen(function* () {
      if (!supportsCredentials(prepared)) {
        return yield* new PiRpcError({
          operation: "launch",
          detail: "This StepFun provider requires Oh My Pi 19.8.16 or newer.",
        });
      }
      const disabled = yield* ompDisabledProviders(configured, agentDir, path, options);
      return yield* acquireOmpDiscoveryOverlay(disabled, instanceDirectory, path);
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.mapError(
        (cause) =>
          new PiRpcError({
            operation: "launch",
            cause,
            detail: "Could not prepare Oh My Pi model discovery settings.",
          }),
      ),
      Effect.flatMap((file) =>
        makeOmpRpcConnection({ ...options, args: [...options.args, "--config", file] }, runtime),
      ),
    );
  return { settings: prepared, environment: scoped, configOverlayPath, connect };
});
