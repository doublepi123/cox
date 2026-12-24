import {
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  TrimmedString,
} from "@t3tools/contracts";
import { PiSettings } from "@t3tools/provider-pi/settings";
import * as Schema from "effect/Schema";

export const OMP_MODEL_ROLES = [
  "default",
  "smol",
  "slow",
  "plan",
  "task",
  "vision",
  "advisor",
  "commit",
  "tiny",
  "memory",
  "widget",
  "judge",
  "image",
  "web",
] as const;

export const OMP_BUNDLED_AGENTS = [
  "task",
  "sonic",
  "scout",
  "reviewer",
  "security-reviewer",
  "seance",
] as const;

export const OMP_EDIT_MODES = [
  "apply_patch",
  "hashline",
  "patch",
  "replace",
  "sloppy",
  "magic",
  "none",
] as const;

export const OMP_MEMORY_BACKENDS = [
  "off",
  "local",
  "hindsight",
  "mnemopi",
  "sharpshooter",
] as const;

export const OMP_VERSION_GATED_SETTINGS = {
  modelPreset: "19.8.6",
  mcpNamespaceThreshold: "19.8.6",
  magicEditMode: "19.8.6",
  persistentThinking: "19.8.6",
  taskCapEffortAtParent: "19.8.7",
  thinkingTitles: "19.8.9",
} as const;

export const OMP_THINKING_LEVELS = [
  "auto",
  "inherit",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;

export interface ParsedOmpSelector {
  readonly target: string;
  readonly thinkingLevel?: string | undefined;
}

const OMP_THINKING_LEVEL_SUFFIXES = [
  "inherit",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;

function parseOmpThinkingSuffix(value: string): string | undefined {
  if (value === "auto") return value;
  const exact = OMP_THINKING_LEVEL_SUFFIXES.find((level) => level === value);
  if (exact !== undefined) return exact;
  if (value.length < 2) return undefined;
  const matches = OMP_THINKING_LEVEL_SUFFIXES.filter((level) => level.startsWith(value));
  return matches.length === 1 ? matches[0] : undefined;
}

function hasKnownOmpModel(
  knownModels: ReadonlyArray<string> | ReadonlySet<string> | undefined,
  selector: string,
): boolean {
  if (knownModels === undefined) return false;
  return "has" in knownModels ? knownModels.has(selector) : knownModels.includes(selector);
}

export function parseOmpSelector(
  selector: string,
  knownModels?: ReadonlyArray<string> | ReadonlySet<string>,
): ParsedOmpSelector | undefined {
  const trimmed = selector.trim();
  if (!trimmed) return undefined;
  if (hasKnownOmpModel(knownModels, trimmed)) return { target: trimmed };
  const separator = trimmed.lastIndexOf(":");
  if (separator <= 0 || separator >= trimmed.length - 1) return { target: trimmed };
  const thinkingLevel = parseOmpThinkingSuffix(trimmed.slice(separator + 1));
  if (thinkingLevel === undefined) return { target: trimmed };
  return { target: trimmed.slice(0, separator), thinkingLevel };
}

export const OmpSettings = makeProviderSettingsSchema(
  {
    ...PiSettings.fields,
    binaryPath: makeBinaryPathSetting("omp").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Oh My Pi binary.",
        providerSettingsForm: { placeholder: "omp", clearWhenEmpty: "omit" },
      }),
    ),
    provider: PiSettings.fields.provider.pipe(
      Schema.annotateKey({
        title: "Model provider",
        description: "Oh My Pi provider ID. Leave empty to use the native configuration.",
        providerSettingsForm: { placeholder: "anthropic", clearWhenEmpty: "omit" },
      }),
    ),
    model: PiSettings.fields.model.pipe(
      Schema.annotateKey({
        title: "Default model",
        description:
          "Oh My Pi model ID or provider/model. Leave empty to inherit the native default.",
        providerSettingsForm: { placeholder: "provider/model", clearWhenEmpty: "omit" },
      }),
    ),
    apiKey: PiSettings.fields.apiKey.pipe(
      Schema.annotateKey({
        title: "API key",
        description:
          "Stored separately on this computer. Leave empty to use existing Oh My Pi credentials.",
        providerSettingsForm: { control: "password", clearWhenEmpty: "omit" },
      }),
    ),
    agentDir: PiSettings.fields.agentDir.pipe(
      Schema.annotateKey({
        title: "Oh My Pi configuration directory",
        description:
          "Optional absolute path for Oh My Pi credentials, models.yml and config.yml. Leave empty to use this Cox instance's configuration.",
        providerSettingsForm: { placeholder: "~/.omp/agent", clearWhenEmpty: "omit" },
      }),
    ),
    launchArgs: PiSettings.fields.launchArgs.pipe(
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed to omp on session start.",
        providerSettingsForm: { clearWhenEmpty: "omit" },
      }),
    ),
    roleModels: Schema.optionalKey(Schema.Record(Schema.String, TrimmedString)).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    autoRoleModels: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    roleFallbacks: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Array(TrimmedString).check(Schema.isMaxLength(8))),
    ).pipe(Schema.annotateKey({ providerSettingsForm: { hidden: true } })),
    agentModels: Schema.optionalKey(Schema.Record(Schema.String, TrimmedString)).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    taskMaxConcurrency: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    taskMaxRecursionDepth: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 4 })),
    ).pipe(Schema.annotateKey({ providerSettingsForm: { hidden: true } })),
    taskIsolation: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    taskCapEffortAtParent: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    thinkingTitles: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    advisorEnabled: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    prewalkEnabled: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    modelPresets: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          modelRoles: Schema.Record(Schema.String, TrimmedString),
          defaultThinkingLevel: Schema.optionalKey(TrimmedString),
        }),
      ),
    ).pipe(Schema.annotateKey({ providerSettingsForm: { hidden: true } })),
    modelPreset: Schema.optionalKey(TrimmedString).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    compactionEnabled: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    compactionThresholdPercent: Schema.optionalKey(Schema.Number).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    compactionKeepRecentTokens: Schema.optionalKey(Schema.Int).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    memoryBackend: Schema.optionalKey(Schema.Literals(OMP_MEMORY_BACKENDS)).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    editMode: Schema.optionalKey(Schema.Literals(OMP_EDIT_MODES)).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    lspEnabled: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    evalPython: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    evalJavaScript: Schema.optionalKey(Schema.Boolean).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    mcpNamespaceThreshold: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ).pipe(Schema.annotateKey({ providerSettingsForm: { hidden: true } })),
    modelServiceWarning: Schema.optionalKey(Schema.String).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["provider", "model", "apiKey", "agentDir", "binaryPath", "launchArgs"],
  },
);
export type OmpSettings = typeof OmpSettings.Type;
