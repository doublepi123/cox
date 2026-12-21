import type { ModelSelection, ProviderOptionDescriptor } from "@t3tools/contracts";
import type {
  ProviderSelectionTransitionInput,
  ProviderSelectionTransitionPlan,
} from "@t3tools/provider-core/server/selectionTransition";
import { PiRpcError, type PiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/server";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { stringify } from "yaml";
import { ompRecord } from "./framing.ts";

const controls = [
  { id: "ompSessionAdvisor", state: "advisorEnabled", label: "Advisor" },
  { id: "ompSessionLongContext", state: "extendedContextEnabled", label: "Long context" },
  { id: "ompSessionCompaction", state: "autoCompactionEnabled", label: "Automatic compaction" },
] as const;

type SessionOption = (typeof controls)[number]["id"];

function choice(selection: ModelSelection, id: SessionOption): boolean | undefined {
  const value = getModelSelectionStringOptionValue(selection, id);
  return value === "on" ? true : value === "off" ? false : undefined;
}

export function ompSessionDescriptors(state: unknown): ReadonlyArray<ProviderOptionDescriptor> {
  const snapshot = ompRecord(state);
  return controls.flatMap(({ id, state, label }) =>
    typeof snapshot[state] !== "boolean"
      ? []
      : [
          {
            id,
            label,
            type: "select" as const,
            currentValue: "inherit",
            options: [
              { id: "inherit", label: "Inherit" },
              { id: "on", label: "On" },
              { id: "off", label: "Off" },
            ],
          },
        ],
  );
}

export function ompSelectionTransition({
  current,
  target,
}: ProviderSelectionTransitionInput): ProviderSelectionTransitionPlan {
  for (const { id } of controls) {
    const next = choice(target, id);
    if (id === "ompSessionAdvisor" && next !== undefined) continue;
    if (choice(current, id) !== next) return { type: "restart_session" };
  }
  return { type: "apply_on_next_turn" };
}

export const ompSessionLaunchArgs = Effect.fn("ompSessionLaunchArgs")(function* (
  args: ReadonlyArray<string>,
  selection: ModelSelection,
  directory: string,
) {
  const extendedContext = choice(selection, "ompSessionLongContext");
  const compaction = choice(selection, "ompSessionCompaction");
  if (extendedContext === undefined && compaction === undefined) return args;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* fs.makeTempFileScoped({ directory, prefix: "omp-session-", suffix: ".yml" });
  yield* fs.writeFileString(
    path,
    stringify({
      ...(extendedContext === undefined ? {} : { extendedContext }),
      ...(compaction === undefined ? {} : { compaction: { enabled: compaction } }),
    }),
    { mode: 0o600 },
  );
  return [...args, "--config", path];
});

export const applyOmpSessionOptions = Effect.fn("applyOmpSessionOptions")(function* (
  connection: PiRpcConnection,
  selection: ModelSelection,
  state: PiRpcRecord,
) {
  const advisor = choice(selection, "ompSessionAdvisor");
  for (const { id, state: field, label } of controls) {
    const expected = choice(selection, id);
    if (expected === undefined || state[field] === expected) continue;
    if (id !== "ompSessionAdvisor" || typeof state[field] !== "boolean") {
      return yield* new PiRpcError({
        operation: "get_state",
        detail: `Oh My Pi did not confirm ${label}. Select Inherit or reopen the session.`,
      });
    }
  }
  if (advisor === undefined || state.advisorEnabled === advisor) return;
  if (
    state.isStreaming === true ||
    state.isCompacting === true ||
    (typeof state.queuedMessageCount === "number" && state.queuedMessageCount > 0)
  ) {
    return yield* new PiRpcError({
      operation: "advisor",
      detail: "Oh My Pi is busy. Wait for the current work to finish before switching Advisor.",
    });
  }
  const result = ompRecord(
    yield* connection.request({
      type: "prompt",
      message: advisor ? "/advisor on" : "/advisor off",
    }),
  );
  if (
    result.agentInvoked !== false ||
    ompRecord(yield* connection.request({ type: "get_state" })).advisorEnabled !== advisor
  ) {
    return yield* new PiRpcError({
      operation: "advisor",
      detail: "Oh My Pi did not confirm the requested Advisor mode.",
    });
  }
});

export function hasOmpSessionOptions(selection: ModelSelection): boolean {
  return controls.some(({ id }) => choice(selection, id) !== undefined);
}
