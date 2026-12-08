import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { resolveCommandPath } from "@t3tools/shared/shell";
import { omoModelReasoningLevels } from "@t3tools/shared/omoRecommendations";
import {
  OMO_NATIVE_AGENT_ROLES,
  OMO_NATIVE_CATEGORY_ROLES,
  officialOmoAssignment,
  omoRoleInfo,
} from "@t3tools/shared/omoRoles";
import { piEnvironment } from "@t3tools/provider-pi/server";
import { OmoReasoningLevel } from "@t3tools/contracts";
import {
  omoFallbackModelSlug,
  omoFallbackReasoning,
  OmoRoleName,
  type OmoRoleFallbackEntry,
  type OmoSettings,
} from "../settings.ts";
import { omoInstanceDirectory } from "./usage.ts";
import { OMO_MINIMUM_VERSION } from "./compatibility.ts";

export { OMO_INSTALL_SPEC, OMO_MINIMUM_VERSION, isSupportedOmoVersion } from "./compatibility.ts";
export const OMO_VERSION = OMO_MINIMUM_VERSION;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isOmoRoleName = Schema.is(OmoRoleName);
const isOmoReasoningLevel = Schema.is(OmoReasoningLevel);
const decodePackageManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ name: Schema.optional(Schema.String) })),
);

const agents = OMO_NATIVE_AGENT_ROLES.map((role) => role.name);
const categories = [...OMO_NATIVE_CATEGORY_ROLES.map((role) => role.name), "deep"];

export function omoEnvironment(
  settings: OmoSettings,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const next = piEnvironment(settings, environment);
  if (settings.modelServiceManaged) {
    for (const key of Object.keys(next)) {
      if (
        !key.startsWith("COX_") &&
        (/(?:_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN)(?:_\d+)?$/.test(key) ||
          [
            "HF_TOKEN",
            "COPILOT_GITHUB_TOKEN",
            "GITHUB_COPILOT_TOKEN",
            "GOOGLE_APPLICATION_CREDENTIALS",
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "AWS_BEARER_TOKEN_BEDROCK",
          ].includes(key))
      )
        delete next[key];
    }
  }
  if (settings.agentDir?.trim()) {
    next.OMO_CODING_AGENT_DIR = settings.agentDir.trim();
    next.SENPI_CODING_AGENT_DIR = settings.agentDir.trim();
  } else {
    delete next.OMO_CODING_AGENT_DIR;
    delete next.SENPI_CODING_AGENT_DIR;
    delete next.PI_CODING_AGENT_DIR;
  }
  delete next.COX_OMO_SESSION_SELECTION;
  delete next.COX_OMO_DEFAULT_REASONING;
  delete next.COX_OMO_MANAGED_MODELS;
  delete next.COX_OMO_ALLOWED_MODELS;
  delete next.COX_OMO_TASK_CONFIG;
  delete next.COX_OMO_FIXED_ROLES;
  delete next.COX_OMO_PROFILE_UPSTREAM_IDS;
  if (settings.defaultReasoning) {
    next.COX_OMO_DEFAULT_REASONING = settings.defaultReasoning;
  }
  next.COX_NATIVE_PERMISSIONS = "1";
  next.SENPI_PROMPT_SURFACE ??= "app";
  delete next.OMO_MEMORY_PUSH_SYNC;
  delete next.OMO_MEMORY_HOME;
  delete next.OMO_MEMORY_RUN_SUPERVISOR_PATH;
  next.COX_OMO_AUTOMATIC_MEMORY = settings.automaticMemory ? "1" : "0";
  delete next.SENPI_RPC_CLIENT_CAPABILITIES;
  delete next.OMO_RPC_CLIENT_CAPABILITIES;
  return next;
}

export function omoTaskConfiguration(settings: OmoSettings, stateDir: string) {
  return buildOmoTaskConfiguration(settings, stateDir).config;
}

export function buildOmoTaskConfiguration(settings: OmoSettings, stateDir: string) {
  const ignoredReasoning: Array<string> = [];
  const selected =
    settings.provider &&
    settings.model &&
    (settings.modelServiceManaged || !settings.model.startsWith(`${settings.provider}/`))
      ? `${settings.provider}/${settings.model}`
      : settings.model;
  const available = new Set(
    settings.customModels.map((model) => (typeof model === "string" ? model : model.slug)),
  );
  const resolve = (model: string | undefined): string | undefined => {
    const result = model || selected;
    if (settings.modelServiceManaged && (result === undefined || !available.has(result)))
      return undefined;
    return result;
  };
  const catalog = settings.customModels.map((model) =>
    typeof model === "string"
      ? { slug: model }
      : {
          slug: model.slug,
          ...(settings.modelServiceUpstreamIds[model.slug]
            ? { modelId: settings.modelServiceUpstreamIds[model.slug] }
            : {}),
          reasoningLevels: omoModelReasoningLevels({ capabilities: model.capabilities ?? null }),
        },
  );
  const automatic = (kind: "agent" | "category", name: string) => {
    const info = omoRoleInfo(kind, name);
    return info ? officialOmoAssignment(info, catalog) : undefined;
  };
  const fixedRoles = { agents: [] as string[], categories: [] as string[] };
  const resolveReasoning = (
    kind: "agent" | "category",
    name: string,
    model: string | undefined,
    rawLevel: string | undefined,
    explicit: boolean,
    suppressDeepDuplicate: boolean,
  ): OmoReasoningLevel | undefined => {
    if (!rawLevel) return undefined;
    if (!isOmoReasoningLevel(rawLevel)) throw new Error("Unsupported OMO thinking strength.");
    if (!settings.modelServiceManaged) return rawLevel;
    const metadata = settings.customModels.find(
      (candidate) => typeof candidate !== "string" && candidate.slug === model,
    );
    const levels = omoModelReasoningLevels({
      capabilities: typeof metadata === "object" ? (metadata.capabilities ?? null) : null,
    });
    if (!levels.some((candidate) => candidate === rawLevel)) {
      if (
        explicit &&
        model !== undefined &&
        !(kind === "category" && name === "deep" && suppressDeepDuplicate)
      )
        ignoredReasoning.push(`${kind} ${name} (${rawLevel} on ${model})`);
      return undefined;
    }
    return rawLevel;
  };
  const assign = (
    kind: "agent" | "category",
    names: ReadonlyArray<string>,
    overrides: Readonly<Record<string, string>>,
    fallbacks: Readonly<Record<string, ReadonlyArray<OmoRoleFallbackEntry>>>,
    reasoning: Readonly<Record<string, string>>,
  ) =>
    Object.fromEntries(
      [
        ...new Set([
          ...names,
          ...Object.keys(overrides),
          ...Object.keys(fallbacks),
          ...Object.keys(reasoning),
        ]),
      ].map((name) => {
        if (!isOmoRoleName(name))
          throw new Error(
            "OMO role names must start with a letter and use letters, numbers, underscores or hyphens; reserved names are not allowed.",
          );
        const explicitPrimary = overrides[name];
        const official = explicitPrimary ? undefined : automatic(kind, name);
        const model = official ? official.model : resolve(explicitPrimary);
        if (explicitPrimary || official)
          fixedRoles[kind === "agent" ? "agents" : "categories"].push(name);
        const explicitPrimaryReasoning = reasoning[name];
        const primaryRawLevel =
          explicitPrimaryReasoning ||
          (official
            ? official.reasoning || undefined
            : !explicitPrimary
              ? settings.defaultReasoning
              : undefined);
        const primaryLevel = resolveReasoning(
          kind,
          name,
          model,
          primaryRawLevel,
          Boolean(explicitPrimaryReasoning),
          Object.hasOwn(reasoning, "deep-low"),
        );
        const seen = new Set<string>();
        const resolvedEntries: Array<{
          readonly slug: string;
          readonly reasoning: OmoReasoningLevel | undefined;
        }> = [];
        if (model !== undefined) {
          seen.add(model);
          resolvedEntries.push({ slug: model, reasoning: primaryLevel });
        }
        for (const fallback of fallbacks[name] ?? []) {
          const rawFallbackSlug = omoFallbackModelSlug(fallback);
          if (!rawFallbackSlug) continue;
          const fallbackModel = resolve(rawFallbackSlug);
          if (fallbackModel === undefined || seen.has(fallbackModel)) continue;
          seen.add(fallbackModel);
          const fallbackRawLevel = omoFallbackReasoning(fallback);
          const fallbackLevel = resolveReasoning(
            kind,
            name,
            fallbackModel,
            fallbackRawLevel,
            Boolean(fallbackRawLevel),
            Object.hasOwn(fallbacks, "deep-low"),
          );
          resolvedEntries.push({ slug: fallbackModel, reasoning: fallbackLevel });
        }
        if (resolvedEntries.length <= 1) {
          const only = resolvedEntries[0];
          const singleLevel = only ? only.reasoning : primaryLevel;
          return [
            name,
            {
              models: only ? [only.slug] : [],
              models_distribution: "round_robin",
              ...(singleLevel ? { reasoning: singleLevel } : {}),
            },
          ];
        }
        return [
          name,
          {
            models: resolvedEntries.map((entry) =>
              entry.reasoning ? { model: entry.slug, reasoning: entry.reasoning } : entry.slug,
            ),
            models_distribution: "sequential",
          },
        ];
      }),
    );
  const categoryModels = {
    ...settings.categoryModels,
    ...(Object.hasOwn(settings.categoryModels, "deep-low")
      ? { deep: settings.categoryModels["deep-low"]! }
      : Object.hasOwn(settings.categoryModels, "deep")
        ? { "deep-low": settings.categoryModels.deep! }
        : {}),
  };
  const categoryReasoning = {
    ...settings.categoryReasoning,
    ...(Object.hasOwn(settings.categoryReasoning, "deep-low")
      ? { deep: settings.categoryReasoning["deep-low"]! }
      : Object.hasOwn(settings.categoryReasoning, "deep")
        ? { "deep-low": settings.categoryReasoning.deep! }
        : {}),
  };
  const categoryFallbacks = {
    ...settings.categoryFallbacks,
    ...(Object.hasOwn(settings.categoryFallbacks, "deep-low")
      ? { deep: settings.categoryFallbacks["deep-low"]! }
      : Object.hasOwn(settings.categoryFallbacks, "deep")
        ? { "deep-low": settings.categoryFallbacks.deep! }
        : {}),
  };
  const agentFallbacks = settings.agentFallbacks;
  const config = {
    agents: assign("agent", agents, settings.agentModels, agentFallbacks, settings.agentReasoning),
    categories: assign(
      "category",
      categories,
      categoryModels,
      categoryFallbacks,
      categoryReasoning,
    ),
    memory: {
      enabled: settings.automaticMemory,
      agent: "cox-global",
      sync: { enabled: false },
      project_scope: { nudge: false, recall: false },
    },
    task: {
      state_dir: stateDir,
      isolation: {
        enabled: settings.taskWorktreeIsolation,
        backend: "auto",
        apply: true,
        merge: "patch",
        commits: "generic",
      },
      default_execution_mode: "in-process",
      process_runner: "child-process",
      host_engine_policy: "fallback",
      host_shard_prewarm: "off",
      default_concurrency: 5,
      global_concurrency: 8,
      max_depth: Math.max(1, Math.min(4, settings.taskMaxDepth ?? 2)),
      residency_max_children: "unlimited",
      resident_idle_timeout_ms: 900_000,
      ttl_ms: 86_400_000,
      resume_children: true,
      warnings: { unavailable_categories: true },
      wait: { min_ms: 5_000, default_ms: 60_000, max_ms: 600_000 },
      team: { max_members: 8, max_parallel_members: 4, max_wall_clock_minutes: 120 },
    },
    teams: {},
  };
  return { config, ignoredReasoning, fixedRoles };
}

export const prepareOmoConfiguration = Effect.fn("prepareOmoConfiguration")(function* (
  settings: OmoSettings,
  environment: NodeJS.ProcessEnv,
  baseDir: string,
  instanceId: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* Effect.try(() => {
    if (!instanceId.trim()) throw new Error("OMO requires a Cox instance ID.");
  });
  const instanceDirectory = omoInstanceDirectory(baseDir, instanceId, path);
  const agentDir = settings.agentDir || path.join(instanceDirectory, "agent");
  const configured: OmoSettings = {
    ...settings,
    binaryPath: settings.binaryPath || "omo",
    agentDir,
    sessionDir: settings.sessionDir || path.join(agentDir, "sessions"),
  };
  const env = omoEnvironment(configured, environment);
  env.COX_OMO_MEMORY_HOME = path.join(instanceDirectory, "memory");
  env.OMO_MEMORY_HOME = env.COX_OMO_MEMORY_HOME;
  const executable = yield* resolveCommandPath(configured.binaryPath!, { env });
  if (executable) {
    const resolved = yield* fs.realPath(executable).pipe(Effect.orElseSucceed(() => executable));
    let directory = path.dirname(resolved);
    for (let index = 0; index < 7; index++) {
      const candidate = path.join(directory, "package.json");
      const manifest = yield* fs.readFileString(candidate).pipe(
        Effect.flatMap(decodePackageManifest),
        Effect.orElseSucceed(() => undefined),
      );
      if (manifest?.name === "omo-ai") {
        env.COX_OMO_PACKAGE_ROOT = directory;
        break;
      }
      const nested = path.join(directory, "node_modules", "omo-ai");
      if (yield* fs.exists(path.join(nested, "plugin", "extensions", "omo.js"))) {
        env.COX_OMO_PACKAGE_ROOT = nested;
        break;
      }
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  const stateDir = path.join(agentDir, "tasks");
  const { config, ignoredReasoning, fixedRoles } = yield* Effect.try(() =>
    buildOmoTaskConfiguration(configured, stateDir),
  );
  const warning = [
    ...(configured.modelServiceWarning ? [configured.modelServiceWarning] : []),
    ...(ignoredReasoning.length > 0
      ? [
          `These OMO role thinking strengths are not supported by their models and were ignored: ${ignoredReasoning.join(", ")}. Choose a supported strength in settings.`,
        ]
      : []),
  ].join(" ");
  env.COX_OMO_TASK_CONFIG = yield* encodeJson(config);
  env.COX_OMO_FIXED_ROLES = yield* encodeJson(fixedRoles);
  env.COX_OMO_MANAGED_MODELS = configured.modelServiceManaged ? "1" : "0";
  env.COX_OMO_ALLOWED_MODELS = yield* encodeJson(
    configured.customModels.map((model) => (typeof model === "string" ? model : model.slug)),
  );
  env.COX_OMO_PROFILE_UPSTREAM_IDS = yield* encodeJson(
    configured.modelServiceManaged ? configured.modelServiceUpstreamIds : {},
  );
  yield* fs.makeDirectory(agentDir, { recursive: true });
  return {
    settings: warning ? { ...configured, modelServiceWarning: warning } : configured,
    environment: env,
  };
});
