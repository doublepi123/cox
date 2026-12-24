import { DatabaseSync } from "node:sqlite";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type { PiRpcSpawnOptions } from "@t3tools/provider-pi/server";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import { parse } from "yaml";
import type { OmpSettings } from "../settings.ts";
import { ompDiscoveryProviders } from "./discoveryProviders.ts";

function mapping(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const readMapping = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.void,
    ),
  );
  if (info === undefined || info.type !== "File") return {} as Record<string, unknown>;
  const text = yield* fs.readFileString(file);
  return yield* Effect.try(() => mapping(parse(text)));
});

const signedInProviders = (file: string) =>
  Effect.try(() => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db
        .prepare("SELECT DISTINCT provider FROM auth_credentials WHERE disabled_cause IS NULL")
        .all();
    } finally {
      db.close();
    }
  }).pipe(Effect.orElseSucceed(() => []));

export const ompDisabledProviders = Effect.fn("ompDisabledProviders")(function* (
  settings: OmpSettings,
  agentDir: string,
  path: Path.Path,
  { args, cwd, env }: Pick<PiRpcSpawnOptions, "args" | "cwd" | "env">,
) {
  const bound = settings.provider?.trim() === "cox";
  const enabled = new Set<string>();
  const disabled = new Set<string>();
  const scoped: Record<string, unknown>[] = [];
  const select = (value: unknown) => {
    if (typeof value !== "string") return;
    const separator = value.indexOf("/");
    if (separator > 0) enabled.add(value.slice(0, separator).trim());
  };
  const selectMap = (values: unknown) => {
    for (const value of Object.values(mapping(values))) select(value);
  };
  const applyConfig = (config: Record<string, unknown>) => {
    if (Array.isArray(config.disabledProviders)) {
      for (const item of config.disabledProviders) {
        if (typeof item === "string") disabled.add(item);
        else {
          const rule = mapping(item);
          const scope: Record<string, unknown> = {};
          for (const key of [
            "path",
            "paths",
            "pathPrefix",
            "pathPrefixes",
            "providers",
            "values",
            "items",
          ]) {
            const value = rule[key];
            if (typeof value === "string") scope[key] = value;
            else if (Array.isArray(value))
              scope[key] = value.filter((item) => typeof item === "string");
          }
          if (scope.providers || scope.values || scope.items) scoped.push(scope);
        }
      }
    }
    selectMap(config.modelRoles);
    selectMap(mapping(config.task).agentModelOverrides);
    for (const chain of Object.values(mapping(mapping(config.retry).fallbackChains))) {
      if (Array.isArray(chain)) chain.forEach(select);
    }
    if (typeof config.modelPreset === "string") {
      selectMap(mapping(mapping(config.modelPresets)[config.modelPreset]).modelRoles);
    }
    if (Array.isArray(config.enabledModels)) config.enabledModels.forEach(select);
  };
  if (settings.provider) enabled.add(settings.provider.trim());
  if (!bound) {
    select(settings.model);
    for (const model of readCustomModelEntries(settings.customModels)) select(model.slug);
    for (const [provider, variables] of ompDiscoveryProviders) {
      if (variables.some((name) => env[name]?.trim())) enabled.add(provider);
    }
    for (const row of yield* signedInProviders(path.join(agentDir, "agent.db"))) {
      if (typeof row.provider === "string") enabled.add(row.provider);
    }
    const models = yield* readMapping(path.join(agentDir, "models.yml"));
    for (const provider of Object.keys(mapping(models.providers))) enabled.add(provider);
  }
  const files = env.PI_CONFIG_FILES?.split(path.sep === "\\" ? ";" : ":").filter(Boolean) ?? [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const equals = arg.indexOf("=");
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const value = equals < 0 ? args[i + 1] : arg.slice(equals + 1);
    if (!value) continue;
    if (flag === "--config") files.push(value);
    else if (flag === "--provider") enabled.add(value);
    else if (flag === "--models") value.split(",").forEach(select);
    else if (flag === "--model" && value === settings.model && settings.provider) continue;
    else if (flag === "--model" || flag === "--smol" || flag === "--slow") select(value);
    else continue;
    if (equals < 0) i++;
  }
  const home = env.HOME || env.USERPROFILE;
  for (const dir of cwd ? [agentDir, path.join(cwd, ".omp")] : [agentDir]) {
    for (const name of ["config.yml", "config.yaml"]) {
      applyConfig(yield* readMapping(path.join(dir, name)));
    }
  }
  for (const file of files) {
    const target = home ? expandHomePath(file, home) : file;
    applyConfig(yield* readMapping(path.resolve(cwd ?? ".", target)));
  }
  for (const [provider] of ompDiscoveryProviders) {
    if (!enabled.has(provider)) disabled.add(provider);
  }
  return [...disabled, ...scoped];
});
