import {
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  OMO_REASONING_LEVELS,
  OmoReasoningLevel,
  TrimmedString,
  OmoRoleName,
  OmoRoleReasoning,
} from "@t3tools/contracts";
import { PiSettings } from "@t3tools/provider-pi/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { OMO_MODEL_PROFILE_IDS, OMO_MODEL_PROFILE_LABELS } from "./modelProfiles.ts";

export { OmoRoleName } from "@t3tools/contracts";
const isOmoRoleName = Schema.is(OmoRoleName);

const OmoRoleModels = Schema.Record(Schema.String, TrimmedString)
  .check(Schema.makeFilter((roles) => Object.keys(roles).every(isOmoRoleName)))
  .pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  );

export const OmoRoleFallbackObject = Schema.Struct({
  model: TrimmedString,
  reasoning: Schema.optionalKey(OmoReasoningLevel),
});
export type OmoRoleFallbackObject = typeof OmoRoleFallbackObject.Type;

export const OmoRoleFallbackEntry = Schema.Union([TrimmedString, OmoRoleFallbackObject]);
export type OmoRoleFallbackEntry = typeof OmoRoleFallbackEntry.Type;

export function omoFallbackModelSlug(entry: OmoRoleFallbackEntry): string {
  return typeof entry === "string" ? entry : entry.model;
}

export function omoFallbackReasoning(entry: OmoRoleFallbackEntry): OmoReasoningLevel | undefined {
  return typeof entry === "string" ? undefined : entry.reasoning;
}

export function normalizeOmoFallbackEntry(
  model: string,
  reasoning?: OmoReasoningLevel | "",
): OmoRoleFallbackEntry {
  return reasoning ? { model, reasoning } : model;
}

const OmoRoleFallbackModels = Schema.Record(
  Schema.String,
  Schema.Array(OmoRoleFallbackEntry).check(Schema.isMaxLength(8)),
)
  .check(Schema.makeFilter((roles) => Object.keys(roles).every(isOmoRoleName)))
  .pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  );

export const OMO_TASK_MAX_DEPTH_MIN = 1;
export const OMO_TASK_MAX_DEPTH_MAX = 4;
export const OMO_TASK_DEFAULT_MAX_DEPTH = 2;

export const OmoSettings = makeProviderSettingsSchema(
  {
    ...PiSettings.fields,
    binaryPath: makeBinaryPathSetting("omo").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the OMO Native binary.",
        providerSettingsForm: { placeholder: "omo", clearWhenEmpty: "omit" },
      }),
    ),
    provider: Schema.optionalKey(TrimmedString).pipe(
      Schema.annotateKey({
        title: "Model provider",
        description: "OMO provider ID. Leave empty to use the native configuration.",
        providerSettingsForm: { placeholder: "anthropic", clearWhenEmpty: "omit" },
      }),
    ),
    model: Schema.optionalKey(TrimmedString).pipe(
      Schema.annotateKey({
        title: "Default model",
        description: "OMO model ID or provider/model. Leave empty to inherit the native default.",
        providerSettingsForm: { placeholder: "provider/model", clearWhenEmpty: "omit" },
      }),
    ),
    defaultReasoning: Schema.optionalKey(OmoReasoningLevel).pipe(
      Schema.annotateKey({
        title: "Default thinking strength",
        description: "Default thinking strength for the default model and roles that inherit it.",
        providerSettingsForm: {
          control: "select",
          clearWhenEmpty: "omit",
          options: [
            { value: "", label: "Model default" },
            ...OMO_REASONING_LEVELS.map((value) => ({ value, label: value })),
          ],
        },
      }),
    ),
    modelProfile: Schema.Literals(OMO_MODEL_PROFILE_IDS).pipe(
      Schema.withDecodingDefault(Effect.succeed("manual")),
      Schema.annotateKey({
        title: "Main agent model profile",
        description:
          "For new chats using the profile in the model picker. A specific model selection and existing chats keep their own model.",
        providerSettingsForm: {
          control: "select",
          options: OMO_MODEL_PROFILE_IDS.map((value) => ({
            value,
            label: OMO_MODEL_PROFILE_LABELS[value],
          })),
        },
      }),
    ),
    apiKey: PiSettings.fields.apiKey.pipe(
      Schema.annotateKey({
        title: "API key",
        description:
          "Stored separately on this computer. Leave empty to use existing OMO credentials.",
        providerSettingsForm: { control: "password", clearWhenEmpty: "omit" },
      }),
    ),
    agentDir: Schema.optionalKey(TrimmedString).pipe(
      Schema.annotateKey({
        title: "OMO configuration directory",
        description: "Optional absolute path for OMO credentials, models.json and native settings.",
        providerSettingsForm: { clearWhenEmpty: "omit" },
      }),
    ),
    launchArgs: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed to OMO Native on session start.",
        providerSettingsForm: { clearWhenEmpty: "omit" },
      }),
    ),
    automaticMemory: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({
        title: "Automatic global memory",
        description:
          "Remember and recall information across projects for this Cox instance. Stored locally in Cox; remote synchronization is disabled. Background memory models use the Cox model service binding.",
      }),
    ),
    agentModels: OmoRoleModels,
    categoryModels: OmoRoleModels,
    agentFallbacks: OmoRoleFallbackModels,
    categoryFallbacks: OmoRoleFallbackModels,
    agentReasoning: OmoRoleReasoning.pipe(
      Schema.withDecodingDefault(Effect.succeed({})),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    categoryReasoning: OmoRoleReasoning.pipe(
      Schema.withDecodingDefault(Effect.succeed({})),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    taskMaxDepth: Schema.Int.check(
      Schema.isBetween({ minimum: OMO_TASK_MAX_DEPTH_MIN, maximum: OMO_TASK_MAX_DEPTH_MAX }),
    ).pipe(
      Schema.withDecodingDefault(Effect.succeed(OMO_TASK_DEFAULT_MAX_DEPTH)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    taskWorktreeIsolation: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    modelServiceManaged: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    modelServiceUpstreamIds: Schema.Record(Schema.String, Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed({})),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    modelServiceWarning: Schema.optionalKey(TrimmedString).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: [
      "provider",
      "model",
      "defaultReasoning",
      "modelProfile",
      "automaticMemory",
      "apiKey",
      "agentDir",
      "binaryPath",
      "launchArgs",
    ],
  },
);
export type OmoSettings = typeof OmoSettings.Type;
