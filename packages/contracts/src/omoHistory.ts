import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const expectedLeafId = TrimmedNonEmptyString;
export const OrchestrationV2OmoHistoryAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("inspect") }),
  Schema.Struct({ type: Schema.Literal("export") }),
  Schema.Struct({
    type: Schema.Literal("edit"),
    entryId: TrimmedNonEmptyString,
    text: Schema.String.check(Schema.isMinLength(1)),
    expectedLeafId,
  }),
  Schema.Struct({
    type: Schema.Literal("resume"),
    entryId: TrimmedNonEmptyString,
    expectedLeafId: Schema.NullOr(expectedLeafId),
  }),
  Schema.Struct({ type: Schema.Literal("continue"), expectedLeafId }),
]);
export type OrchestrationV2OmoHistoryAction = typeof OrchestrationV2OmoHistoryAction.Type;

export const OrchestrationV2OmoHistoryInput = Schema.Struct({
  threadId: ThreadId,
  action: OrchestrationV2OmoHistoryAction,
});
export type OrchestrationV2OmoHistoryInput = typeof OrchestrationV2OmoHistoryInput.Type;

export const OrchestrationV2OmoHistoryMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
});
export type OrchestrationV2OmoHistoryMessage = typeof OrchestrationV2OmoHistoryMessage.Type;

export const OrchestrationV2OmoHistoryResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("history"),
    outcome: Schema.Literals([
      "inspected",
      "edited",
      "unchanged",
      "cancelled",
      "navigated",
      "continued",
    ]),
    leafId: Schema.NullOr(TrimmedNonEmptyString),
    messages: Schema.Array(OrchestrationV2OmoHistoryMessage),
    branches: Schema.Array(Schema.Struct({ entryId: TrimmedNonEmptyString, label: Schema.String })),
    canContinue: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("export"), html: Schema.String }),
]);
export type OrchestrationV2OmoHistoryResult = typeof OrchestrationV2OmoHistoryResult.Type;

export class OrchestrationV2OmoHistoryError extends Schema.TaggedError<OrchestrationV2OmoHistoryError>()(
  "OrchestrationV2OmoHistoryError",
  { message: Schema.String },
) {}
