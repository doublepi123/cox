import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type ProviderUsageReader,
  type TranscriptUsageFormat,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { PiSettings } from "../settings.ts";
import { piEnvironment } from "./configuration.ts";
import { PI_ARGUMENTS_WITH_VALUES, resolvePiLaunchArgs } from "./mcpInjection.ts";

/** pi-ai's scripted provider for tests and demos: its usage is made up and never billed. */
export const PI_FAUX_PROVIDER = "faux";

const PiScanState = Schema.Struct({ sessionId: Schema.mutableKey(Schema.String) });
const Usage = Schema.Struct({
  input: Schema.optional(Schema.Unknown),
  output: Schema.optional(Schema.Unknown),
  cacheRead: Schema.optional(Schema.Unknown),
  cacheWrite: Schema.optional(Schema.Unknown),
  cacheWrite1h: Schema.optional(Schema.Unknown),
  reasoning: Schema.optional(Schema.Unknown),
  cost: Schema.optional(Schema.Struct({ total: Schema.Unknown })),
});
const Identity = { id: Schema.NonEmptyString, timestamp: Schema.String };
const Model = { provider: Schema.NonEmptyString, model: Schema.NonEmptyString };
const Entry = Schema.Union([
  Schema.Struct({ type: Schema.Literal("session"), id: Schema.NonEmptyString }),
  Schema.Struct({
    ...Identity,
    type: Schema.Literal("message"),
    message: Schema.Union([
      Schema.Struct({
        ...Model,
        role: Schema.Literal("assistant"),
        responseModel: Schema.optional(Schema.NonEmptyString),
        usage: Usage,
      }),
      Schema.Struct({ role: Schema.Literal("toolResult"), usage: Usage }),
    ]),
  }),
  Schema.Struct({ ...Identity, ...Model, type: Schema.Literal("usage"), usage: Usage }),
  Schema.Struct({
    ...Identity,
    type: Schema.Literals(["compaction", "branch_summary"]),
    usage: Usage,
  }),
]);
const decodeEntry = Schema.decodeUnknownOption(Entry);
const EVENT_KEY_PREFIX = '["pi",';
const LEGACY_OMO_EVENT_KEY_PREFIX = '["omo",';

const parseRecord =
  (provider: "pi" | "omo") =>
  (parsed: unknown, state: typeof PiScanState.Type): readonly UsageRecord[] => {
    const decoded = decodeEntry(parsed);
    if (Option.isNone(decoded)) return [];
    const entry = decoded.value;
    if (entry.type === "session") {
      state.sessionId = entry.id;
      return [];
    }
    const timestampMs = parseTimestampMs(entry.timestamp);
    if (timestampMs === null) return [];
    const source = entry.type === "message" ? entry.message : entry;
    // Only entries Pi attributes are skipped. Tool results and summaries name no model, and the last
    // one in the transcript is no proof: a resume on another model writes no model change.
    if ("provider" in source && source.provider === PI_FAUX_PROVIDER) return [];
    const usage = source.usage;
    // Auxiliary tool/summary records lack model attribution; match Pi's breakdown.
    const rateModel =
      "model" in source
        ? "responseModel" in source
          ? (source.responseModel ?? source.model)
          : source.model
        : undefined;
    const model =
      "provider" in source
        ? `${source.provider}/${source.provider === "cox" ? source.model : rateModel}`
        : "Tools/summaries";
    const outputTokens = tokenCount(usage.output);
    const totals = {
      // Pi's input/cache counters are already disjoint.
      uncachedInputTokens: tokenCount(usage.input),
      cachedInputTokens: tokenCount(usage.cacheRead),
      cacheCreationTokens: tokenCount(usage.cacheWrite),
      outputTokens,
      reasoningTokens: Math.min(outputTokens, tokenCount(usage.reasoning)),
    };
    const cacheCreation1hTokens = Math.min(
      totals.cacheCreationTokens,
      tokenCount(usage.cacheWrite1h),
    );
    const cost = usage.cost?.total;
    // Omitted Pi rates default to zero; use shared estimates without positive transcript cost.
    const reportedCostUsd =
      typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : null;
    if (totalTokens(totals) === 0 && reportedCostUsd === null) return [];
    return [
      {
        provider,
        timestampMs,
        model,
        ...(rateModel === undefined ? {} : { rateModel }),
        sessionId: state.sessionId,
        totals,
        ...(cacheCreation1hTokens > 0 ? { cacheCreation1hTokens } : {}),
        reportedCostUsd,
        speed: "standard",
        // Forks and Pi/OMO directory copies preserve IDs/timestamps; short random IDs need timestamp/model to avoid cross-session collisions.
        dedupeKey: JSON.stringify(["pi", entry.id, entry.timestamp, model]),
      },
    ];
  };

/** Pi-format session transcripts, shared by Pi and the Pi-based OMO Native runtime. */
export const makePiTranscriptUsageFormat = (
  provider: "pi" | "omo",
): TranscriptUsageFormat<typeof PiScanState.Type> => {
  const parse = parseRecord(provider);
  return {
    selectFields: {
      type: true,
      id: true,
      timestamp: true,
      provider: true,
      model: true,
      usage: true,
      message: { role: true, provider: true, model: true, responseModel: true, usage: true },
    },
    usageMarkers: ['"usage"', '"session"'],
    parseLine: (line, state) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return [];
      }
      return parse(parsed, state);
    },
    parseProjected: parse,
    migrateDedupeKey: (key) =>
      key.startsWith(LEGACY_OMO_EVENT_KEY_PREFIX)
        ? EVENT_KEY_PREFIX + key.slice(LEGACY_OMO_EVENT_KEY_PREFIX.length)
        : key,
    state: { initial: () => ({ sessionId: "" }), schema: PiScanState },
  };
};

export const piUsageFormat = makePiTranscriptUsageFormat("pi");

export type PiUsageReaderEnv = FileSystem.FileSystem | Path.Path;

const decodePiSessionDirSetting = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ sessionDir: Schema.optional(Schema.String) })),
);

export interface PiLaunchDirectoryArgs {
  readonly valid: boolean;
  readonly sessionDir: string | null;
  readonly agentDir: string | null;
}

export function piLaunchDirectoryArgs(launchArgs: string): PiLaunchDirectoryArgs {
  const resolved = resolvePiLaunchArgs(launchArgs);
  if (!resolved.ok) return { valid: false, sessionDir: null, agentDir: null };
  let sessionDir: string | null = null;
  let agentDir: string | null = null;
  for (let index = 0; index < resolved.args.length; index += 1) {
    const arg = resolved.args[index];
    if (arg === undefined || !PI_ARGUMENTS_WITH_VALUES.has(arg)) continue;
    const value = resolved.args[index + 1] ?? "";
    index += 1;
    if (arg === "--session-dir") sessionDir = value || null;
    if (arg === "--agent-dir") agentDir = value || null;
  }
  return { valid: true, sessionDir, agentDir };
}

export function piLaunchSessionDir(launchArgs: string): string | undefined {
  return piLaunchDirectoryArgs(launchArgs).sessionDir ?? undefined;
}

export function piLaunchAgentDir(launchArgs: string): string | undefined {
  return piLaunchDirectoryArgs(launchArgs).agentDir ?? undefined;
}

type PiDirectoryResolution =
  | { readonly kind: "invalid" }
  | { readonly kind: "unresolved" }
  | { readonly kind: "directory"; readonly dir: string };

const resolveAbsolutePiPath = (
  path: Path.Path,
  value: string,
  home: string,
): string | undefined => {
  const expanded = expandHomePath(value, home);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : undefined;
};

const resolvePiExplicitDirectory = (
  path: Path.Path,
  value: string | undefined,
  home: string,
): string | undefined => {
  if (!value) return undefined;
  return resolveAbsolutePiPath(path, value, home);
};

const resolvePiProfileSessionsDir = (
  path: Path.Path,
  home: string,
  agentDir: string,
): Effect.Effect<PiDirectoryResolution, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const settings = yield* (yield* FileSystem.FileSystem)
      .readFileString(path.join(agentDir, "settings.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const configured = Option.getOrUndefined(decodePiSessionDirSetting(settings))?.sessionDir;
    if (!configured) return { kind: "directory", dir: path.join(agentDir, "sessions") } as const;
    const configuredDir = resolveAbsolutePiPath(path, configured, home);
    return configuredDir === undefined
      ? ({ kind: "unresolved" } as const)
      : ({ kind: "directory", dir: configuredDir } as const);
  });

const resolvePiSessionRoot = (
  path: Path.Path,
  home: string,
  environment: NodeJS.ProcessEnv,
  overrides: { readonly sessionDir?: string; readonly agentDir?: string },
): Effect.Effect<PiDirectoryResolution, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    for (const value of [overrides.sessionDir, environment.PI_CODING_AGENT_SESSION_DIR]) {
      if (!value) continue;
      const resolved = resolveAbsolutePiPath(path, value, home);
      return resolved === undefined
        ? ({ kind: "unresolved" } as const)
        : ({ kind: "directory", dir: resolved } as const);
    }
    let agentDir: string;
    if (overrides.agentDir) {
      const resolved = resolveAbsolutePiPath(path, overrides.agentDir, home);
      if (resolved === undefined) return { kind: "unresolved" } as const;
      agentDir = resolved;
    } else if (environment.PI_CODING_AGENT_DIR) {
      const resolved = resolveAbsolutePiPath(path, environment.PI_CODING_AGENT_DIR, home);
      if (resolved === undefined) return { kind: "unresolved" } as const;
      agentDir = resolved;
    } else {
      agentDir = path.resolve(home, ".pi", "agent");
    }
    return yield* resolvePiProfileSessionsDir(path, home, agentDir);
  });

export const piUsageReader: ProviderUsageReader<PiSettings, PiUsageReaderEnv> = {
  kind: "transcripts",
  provider: "pi",
  format: piUsageFormat,
  directories: Effect.fn("piUsageReader.directories")(function* ({
    environment,
    config,
    modelServiceAgentDir,
  }) {
    const path = yield* Path.Path;
    const hostHome = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const launchHome = piHome(environment, hostHome, platform);
    const launch =
      config === undefined
        ? ({ valid: true, sessionDir: null, agentDir: null } as const)
        : piLaunchDirectoryArgs(config.launchArgs);
    const launchEnvironment = config ? piEnvironment(config, environment) : environment;
    const actual = launch.valid
      ? yield* resolvePiSessionRoot(path, launchHome, launchEnvironment, {
          ...(launch.sessionDir === null ? {} : { sessionDir: launch.sessionDir }),
          ...(launch.agentDir === null ? {} : { agentDir: launch.agentDir }),
        })
      : ({ kind: "invalid" } as const);
    const hasLaunchOverride =
      !launch.valid || launch.sessionDir !== null || launch.agentDir !== null;
    const hasHistoryCandidate =
      Boolean(config?.agentDir?.trim()) ||
      Boolean(launchEnvironment.PI_CODING_AGENT_SESSION_DIR?.trim());
    const history =
      hasLaunchOverride && hasHistoryCandidate
        ? yield* resolvePiSessionRoot(path, launchHome, launchEnvironment, {})
        : undefined;
    const directories: Array<{ readonly dir: string }> = [];
    const seen = new Set<string>();
    const addDirectory = (dir: string | undefined) => {
      if (dir === undefined) return;
      const resolved = path.resolve(dir);
      if (seen.has(resolved)) return;
      seen.add(resolved);
      directories.push({ dir: resolved });
    };
    addDirectory(actual.kind === "directory" ? actual.dir : undefined);
    addDirectory(resolvePiExplicitDirectory(path, config?.sessionDir?.trim(), launchHome));
    addDirectory(
      modelServiceAgentDir === undefined ? undefined : path.join(modelServiceAgentDir, "sessions"),
    );
    addDirectory(history?.kind === "directory" ? history.dir : undefined);
    return directories;
  }),
};

export function piHome(
  environment: NodeJS.ProcessEnv,
  hostHome: string,
  platform: NodeJS.Platform,
): string {
  return (platform === "win32" ? environment.USERPROFILE : environment.HOME) || hostHome;
}

/** Where Pi stores session JSONL files for a provider environment, matching Pi's own lookup. */
export const resolvePiSessionsDir = Effect.fn("resolvePiSessionsDir")(function* (
  environment: NodeJS.ProcessEnv,
  home: string,
) {
  const path = yield* Path.Path;
  const sessionDir = environment.PI_CODING_AGENT_SESSION_DIR;
  if (sessionDir) return path.resolve(expandHomePath(sessionDir, home));
  const agentDirEnv = environment.PI_CODING_AGENT_DIR;
  const agentDir = path.resolve(
    agentDirEnv ? expandHomePath(agentDirEnv, home) : path.join(home, ".pi", "agent"),
  );
  const settings = yield* (yield* FileSystem.FileSystem)
    .readFileString(path.join(agentDir, "settings.json"))
    .pipe(Effect.orElseSucceed(() => ""));
  const configured = Option.getOrUndefined(decodePiSessionDirSetting(settings))?.sessionDir;
  // A relative global sessionDir follows each launch's cwd, so only an absolute one names one folder.
  const settingsDir = configured ? expandHomePath(configured, home) : undefined;
  if (settingsDir !== undefined && path.isAbsolute(settingsDir)) return path.resolve(settingsDir);
  return path.join(agentDir, "sessions");
});
