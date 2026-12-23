import { type ServerProviderModel, OmoModelRoutingRow } from "@t3tools/contracts";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import {
  buildServerProvider,
  parseGenericCliVersion,
  spawnAndCollect,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  configuredPiLaunchArgs,
  PiRpcError,
  PiRpcTimeoutError,
  piModelCapabilities,
  parsePiDiscoveredCommands,
  withPiBuiltinSlashCommands,
} from "@t3tools/provider-pi/server";
import type { OmoSettings } from "../settings.ts";
import { buildOmoLaunch } from "./extension.ts";
import { makeOmoRpcConnection, OMO_STARTUP_TIMEOUT_MS } from "./runtime.ts";
import { omoSubscriptionLimits } from "./subscriptionLimits.ts";
import { configuredOmoRoutingRows } from "./routing.ts";
import {
  inventoryModel,
  modelsFromSettings,
  presentation,
  record,
  type OmoInventoryModel,
} from "./statusModels.ts";
import {
  OMO_MINIMUM_VERSION,
  isSupportedOmoVersion,
  type OmoRuntimeConfiguration,
} from "./configuration.ts";

const isRoutingSnapshot = Schema.is(
  Schema.Struct({ schemaVersion: Schema.Literal(1), rows: Schema.Array(Schema.Unknown) }),
);
const isRoutingRow = Schema.is(OmoModelRoutingRow);

export function omoModelRoutingRows(payload: unknown): readonly OmoModelRoutingRow[] | undefined {
  return isRoutingSnapshot(payload) ? payload.rows.filter(isRoutingRow) : undefined;
}

const isPiRpcError = Schema.is(PiRpcError);
const isPiRpcTimeoutError = Schema.is(PiRpcTimeoutError);
const OMO_PROBE_TIMEOUT_SECONDS = OMO_STARTUP_TIMEOUT_MS / 1_000 + 30;

export function omoProbeFailureMessage(error: unknown): string {
  const timeout = (value: unknown) =>
    isPiRpcTimeoutError(value)
      ? `${value.operation} timed out after ${value.timeoutMs}ms`
      : undefined;
  const detail = (isPiRpcError(error) ? (error.detail ?? timeout(error.cause)) : timeout(error))
    ?.trim()
    .replace(/\.+$/, "")
    .slice(0, 500);
  return detail
    ? `Cox could not start OMO Native: ${detail}.`
    : "Cox could not start OMO Native. Check the installation and model configuration.";
}

export const initialOmoSnapshot = Effect.fn("initialOmoSnapshot")(function* (
  settings: OmoSettings,
) {
  return buildServerProvider({
    presentation,
    enabled: settings.enabled,
    checkedAt: DateTime.formatIso(yield* DateTime.now),
    models: modelsFromSettings(settings),
    probe: {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? "Checking OMO Native availability..."
        : (settings.modelServiceWarning ?? "OMO Native is disabled in Cox settings."),
    },
  });
});

export const checkOmoStatus = Effect.fn("checkOmoStatus")(function* (
  settings: OmoSettings,
  environment: NodeJS.ProcessEnv,
  cwd: string,
  extensionPath?: string,
  runtimeConfiguration?: OmoRuntimeConfiguration,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  if (!settings.enabled) return yield* initialOmoSnapshot(settings);
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  let installedVersion: string | null = null;
  const fallback = (message: string, installed = false, version: string | null = null) =>
    buildServerProvider({
      presentation,
      enabled: true,
      checkedAt,
      models: modelsFromSettings(settings),
      probe: { installed, version, status: "warning", auth: { status: "unknown" }, message },
    });
  const probe = yield* Effect.gen(function* () {
    const binary = settings.binaryPath || "omo";
    const resolved = yield* resolveSpawnCommand(binary, ["--version"], { env: environment });
    const output = yield* spawnAndCollect(
      binary,
      ChildProcess.make(resolved.command, resolved.args, {
        env: environment,
        extendEnv: false,
        shell: resolved.shell,
      }),
    );
    const version = output.code === 0 ? parseGenericCliVersion(output.stdout) : null;
    installedVersion = version;
    if (!version)
      return fallback(
        "OMO Native is not installed. Install it in Cox or select the official omo binary.",
      );
    if (!isSupportedOmoVersion(version))
      return fallback(
        `OMO Native ${version} is unsupported. Install OMO Native ${OMO_MINIMUM_VERSION} or newer.`,
        true,
        version,
      );
    const active =
      runtimeConfiguration === undefined ? undefined : yield* runtimeConfiguration.refresh(version);
    const activeSettings = active?.settings ?? settings;
    const activeEnvironment = active?.environment ?? environment;
    const args = configuredPiLaunchArgs(activeSettings);
    if (!args.ok) return fallback(args.message, true, version);
    const launch = buildOmoLaunch({
      launchArgs: args.args,
      environment: activeEnvironment,
      mcpSession: undefined,
      extensionPath,
      ephemeral: true,
      shortLived: true,
      disableTools: true,
    });
    const connection = yield* makeOmoRpcConnection({
      command: binary,
      ...launch,
      env: { ...launch.env, COX_OMO_ROUTING_PROBE: "1" },
      cwd,
    });
    yield* Stream.fromQueue(connection.events).pipe(
      Stream.runDrain,
      Effect.ignore,
      Effect.forkScoped,
    );
    const inventory = record(yield* connection.request({ type: "get_available_models" }));
    const inventoryModels: Array<OmoInventoryModel> = [];
    const discovered: Array<ServerProviderModel> = [];
    for (const value of Array.isArray(inventory.models) ? inventory.models : []) {
      const model = inventoryModel(value);
      if (model === undefined) continue;
      if (settings.modelServiceManaged && model.provider !== "cox") continue;
      inventoryModels.push(model);
      discovered.push({
        slug: `${model.provider}/${model.id}`,
        name: model.name ?? model.id,
        subProvider: model.provider,
        isCustom: false,
        capabilities: piModelCapabilities(record(value), undefined),
      });
    }
    const commands = parsePiDiscoveredCommands(
      yield* connection.request({ type: "get_commands" }).pipe(Effect.orElseSucceed(() => ({}))),
    );
    const routingPayload =
      extensionPath === undefined
        ? undefined
        : yield* connection
            .request(
              { type: "extension_request", name: "omo.modelRouting.resolve", data: {} },
              2_000,
            )
            .pipe(Effect.orElseSucceed(() => undefined));
    const omoModelRouting =
      extensionPath === undefined
        ? undefined
        : (omoModelRoutingRows(routingPayload) ??
          configuredOmoRoutingRows(activeSettings, installedVersion));
    const usageLimits = omoSubscriptionLimits(
      yield* connection
        .request({ type: "get_subscription_limits" }, 2_000)
        .pipe(Effect.orElseSucceed(() => undefined)),
    );
    const draft = buildServerProvider({
      presentation,
      enabled: true,
      checkedAt,
      models: modelsFromSettings(activeSettings, discovered, inventoryModels),
      ...commands,
      slashCommands: withPiBuiltinSlashCommands(commands.slashCommands),
      probe: {
        installed: true,
        version,
        ...(usageLimits === undefined ? {} : { usageLimits }),
        status: discovered.length ? "ready" : "warning",
        auth: { status: discovered.length ? "authenticated" : "unauthenticated", type: "omo" },
        ...(discovered.length && !activeSettings.modelServiceWarning
          ? {}
          : {
              message:
                activeSettings.modelServiceWarning ??
                "Configure a model service binding or OMO Native model credentials.",
            }),
        ...(activeSettings.modelServiceWarning ? { status: "warning" as const } : {}),
      },
    });
    return omoModelRouting === undefined ? draft : { ...draft, omoModelRouting };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: Duration.seconds(OMO_PROBE_TIMEOUT_SECONDS),
      orElse: () =>
        Effect.succeed(
          fallback(
            `OMO Native did not finish starting within ${OMO_PROBE_TIMEOUT_SECONDS} seconds. Check the installation and model configuration.`,
            installedVersion !== null,
            installedVersion,
          ),
        ),
    }),
    Effect.catch((error) =>
      Effect.succeed(
        fallback(omoProbeFailureMessage(error), installedVersion !== null, installedVersion),
      ),
    ),
  );
  return probe;
});
