import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const OMO_MEMORY_MAX_FILE_BYTES = 262_144;
export const OMO_MEMORY_MAX_PATH_LENGTH = 512;

export const OmoMemoryCategory = Schema.Literals([
  "system",
  "notes",
  "reference",
  "people",
  "skills",
  "other",
]);
export type OmoMemoryCategory = typeof OmoMemoryCategory.Type;

export const OmoMemoryFileEntry = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(OMO_MEMORY_MAX_PATH_LENGTH)),
  category: OmoMemoryCategory,
  description: Schema.optional(Schema.String),
  size: NonNegativeInt,
  updatedAt: IsoDateTime,
  readOnly: Schema.Boolean,
});
export type OmoMemoryFileEntry = typeof OmoMemoryFileEntry.Type;

export const OmoMemoryListInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type OmoMemoryListInput = typeof OmoMemoryListInput.Type;

export const OmoMemoryListResult = Schema.Struct({
  memoryRoot: TrimmedNonEmptyString,
  initialized: Schema.Boolean,
  files: Schema.Array(OmoMemoryFileEntry),
});
export type OmoMemoryListResult = typeof OmoMemoryListResult.Type;

export const OmoMemoryReadInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(OMO_MEMORY_MAX_PATH_LENGTH)),
});
export type OmoMemoryReadInput = typeof OmoMemoryReadInput.Type;

export const OmoMemoryReadResult = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(OMO_MEMORY_MAX_PATH_LENGTH)),
  content: Schema.String,
  readOnly: Schema.Boolean,
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type OmoMemoryReadResult = typeof OmoMemoryReadResult.Type;

export const OmoMemoryWriteInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(OMO_MEMORY_MAX_PATH_LENGTH)),
  content: Schema.String.check(Schema.isMaxLength(OMO_MEMORY_MAX_FILE_BYTES)),
  reason: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
});
export type OmoMemoryWriteInput = typeof OmoMemoryWriteInput.Type;

export const OmoMemoryWriteResult = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(OMO_MEMORY_MAX_PATH_LENGTH)),
  committed: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type OmoMemoryWriteResult = typeof OmoMemoryWriteResult.Type;

export class OmoMemoryError extends Schema.TaggedError<OmoMemoryError>()("OmoMemoryError", {
  message: Schema.String,
}) {}
