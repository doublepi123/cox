import type { ModelSelection } from "@t3tools/contracts";
import {
  PiRpcError,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiSelectionNotice,
} from "@t3tools/provider-pi/server";
import { getModelSelectionBooleanOptionValue } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import { applyOmpSessionOptions, hasOmpSessionOptions } from "./sessionOptions.ts";

function record(value: unknown): PiRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};
}

function warning(message: string): PiSelectionNotice {
  return { message, level: "warning" };
}

export const applyOmpSelectionOptions = Effect.fn("OmpRuntime.applySelectionOptions")(function* (
  connection: PiRpcConnection,
  input: { readonly modelSelection: ModelSelection; readonly cwd: string | null },
) {
  const requested = getModelSelectionBooleanOptionValue(input.modelSelection, "fastMode");
  const sessionOptions = hasOmpSessionOptions(input.modelSelection);
  if (requested === undefined && !sessionOptions) return [];
  const state = record(yield* connection.request({ type: "get_state" }));
  if (sessionOptions) yield* applyOmpSessionOptions(connection, input.modelSelection, state);
  if (requested === undefined) return [];
  if (state.fastModeSupported === false && requested) {
    return [warning("Fast mode is unavailable for the current model.")];
  }
  const fastModeEnabled = state.fastModeEnabled === true;
  const fastModeActive = state.fastModeActive === true;
  if (requested ? fastModeEnabled : !fastModeEnabled && !fastModeActive) return [];
  const result = yield* connection.request({ type: "set_fast_mode", enabled: requested }).pipe(
    Effect.map((value) => ({ applied: true as const, value: record(value) })),
    Effect.catchTag("PiRpcError", (error) =>
      Effect.succeed({
        applied: false as const,
        detail: error.detail ?? "Oh My Pi refused the Fast mode change.",
      }),
    ),
  );
  if (!requested) {
    if (!result.applied) {
      return yield* new PiRpcError({
        operation: "set_fast_mode",
        detail: result.detail,
      });
    }
    if (result.value.enabled !== false || result.value.active === true) {
      return yield* new PiRpcError({
        operation: "set_fast_mode",
        detail: "Oh My Pi did not disable Fast mode.",
      });
    }
    const after = record(yield* connection.request({ type: "get_state" }));
    if (after.fastModeEnabled === true || after.fastModeActive === true) {
      return yield* new PiRpcError({
        operation: "set_fast_mode",
        detail: "Oh My Pi did not confirm that Fast mode is off.",
      });
    }
    return [];
  }
  if (!result.applied) return [warning(result.detail)];
  if (result.value.enabled !== true)
    return [warning("Oh My Pi did not apply the requested Fast mode.")];
  return [];
});
