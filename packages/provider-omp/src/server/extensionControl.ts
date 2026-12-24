// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OmpControlAction } from "@t3tools/contracts";
import { PiRpcError, type PiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/server";

export const OMP_CONTROL_CHALLENGE_ENV = "COX_OMP_CONTROL_CHALLENGE";
export const OMP_CONTROL_INPUT_PREFIX = "cox-omp-control:";
export const OMP_CONTROL_RESULT_PREFIX = "cox-omp-control-result:";

const CONTROL_TIMEOUT_MS = 30_000;
const CONTROL_TEXT_MAX_CHARS = 32_000;
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export type OmpControlEditAction = {
  readonly type: "edit";
  readonly entryId: string;
  readonly text: string;
  readonly expectedLeafId: string;
};

export type OmpExtensionControlAction = OmpControlAction | OmpControlEditAction;

export interface OmpExtensionControl {
  readonly env: { readonly [OMP_CONTROL_CHALLENGE_ENV]: string };
  readonly observe: (event: PiRpcRecord) => boolean;
  readonly request: (
    send: PiRpcConnection["send"],
    nativeThreadId: string,
    action: OmpExtensionControlAction,
  ) => Effect.Effect<unknown, PiRpcError>;
  readonly reset: () => void;
}

interface PendingControl {
  readonly id: string;
  readonly nativeThreadId: string;
  readonly action: PiRpcRecord;
  readonly turn: Deferred.Deferred<void, PiRpcError>;
  readonly ready: Deferred.Deferred<void, PiRpcError>;
  readonly result: Deferred.Deferred<unknown, PiRpcError>;
  settled: boolean;
}

const controlError = (detail: string, errorCode?: string) =>
  new PiRpcError({
    operation: "omp-control",
    detail,
    ...(errorCode === undefined ? {} : { errorCode }),
  });

const validText = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= CONTROL_TEXT_MAX_CHARS;

const validIdentifier = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= CONTROL_TEXT_MAX_CHARS;

const recordValue = (value: unknown): PiRpcRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};

const resultError = (value: unknown) => {
  const error = recordValue(value);
  const detail =
    typeof error.message === "string" && error.message.length > 0
      ? error.message
      : "Oh My Pi refused the control request.";
  const errorCode =
    typeof error.code === "string" && error.code.length > 0 ? error.code : undefined;
  return new PiRpcError({
    operation: "omp-control",
    detail,
    ...(errorCode === undefined ? {} : { errorCode }),
  });
};

export function createOmpExtensionControl(): OmpExtensionControl {
  const challenge = NodeCrypto.randomBytes(24).toString("hex");
  const inputTitle = `${OMP_CONTROL_INPUT_PREFIX}${challenge}`;
  const resultPrefix = `${OMP_CONTROL_RESULT_PREFIX}${challenge}:`;
  const env = { [OMP_CONTROL_CHALLENGE_ENV]: challenge };
  let serial = 0;
  let readyId: string | undefined;
  let readyWaiter: PendingControl | undefined;
  let active: PendingControl | undefined;
  const waiting: PendingControl[] = [];

  const promoteNext = () => {
    while (active === undefined && waiting.length > 0) {
      const next = waiting.shift();
      if (next === undefined) return;
      if (next.settled) continue;
      active = next;
      Deferred.doneUnsafe(next.turn, Effect.void);
    }
  };

  const release = (entry: PendingControl) => {
    if (entry.settled) return;
    entry.settled = true;
    const queuedIndex = waiting.indexOf(entry);
    if (queuedIndex >= 0) waiting.splice(queuedIndex, 1);
    if (readyWaiter === entry) readyWaiter = undefined;
    if (active === entry) {
      active = undefined;
      promoteNext();
    }
  };

  const complete = (entry: PendingControl, outcome: Effect.Effect<unknown, PiRpcError>) => {
    if (entry.settled) return;
    entry.settled = true;
    if (readyWaiter === entry) readyWaiter = undefined;
    if (active === entry) {
      active = undefined;
      Deferred.doneUnsafe(entry.result, outcome);
      promoteNext();
      return;
    }
    Deferred.doneUnsafe(entry.result, outcome);
  };

  const handleResult = (payload: string) => {
    let parsed: unknown;
    try {
      parsed = decodeJson(payload);
    } catch {
      return;
    }
    const envelope = recordValue(parsed);
    if (envelope.v !== 1 || typeof envelope.id !== "string") return;
    const entry = active;
    if (entry === undefined || entry.id !== envelope.id) return;
    if (envelope.ok === true) {
      complete(entry, Effect.succeed(envelope.result));
      return;
    }
    complete(entry, Effect.fail(resultError(envelope.error)));
  };

  const observe = (event: PiRpcRecord): boolean => {
    if (event.type !== "extension_ui_request") return false;
    if (event.method === "input" && event.title === inputTitle) {
      if (typeof event.id === "string" && event.id.length > 0) {
        readyId = event.id;
        const waiter = readyWaiter;
        if (waiter !== undefined) {
          readyWaiter = undefined;
          Deferred.doneUnsafe(waiter.ready, Effect.void);
        }
      }
      return true;
    }
    if (
      event.method === "notify" &&
      typeof event.message === "string" &&
      event.message.startsWith(resultPrefix)
    ) {
      handleResult(event.message.slice(resultPrefix.length));
      return true;
    }
    return false;
  };

  const request: OmpExtensionControl["request"] = Effect.fn("request")(function* (
    send: PiRpcConnection["send"],
    nativeThreadId: string,
    action: OmpExtensionControlAction,
  ) {
    if (!validIdentifier(nativeThreadId))
      return yield* controlError(
        "The owning Oh My Pi session is no longer active.",
        "stale_session",
      );
    let wireAction: PiRpcRecord;
    switch (action.type) {
      case "memoryStatus":
        wireAction = { type: "memoryStatus" };
        break;
      case "memorySearch":
        if (!validText(action.query))
          return yield* controlError("The memory search query must be non-empty text.");
        wireAction = { type: "memorySearch", query: action.query };
        break;
      case "memorySave":
        if (!validText(action.content))
          return yield* controlError("The memory content must be non-empty text.");
        wireAction = { type: "memorySave", content: action.content };
        break;
      case "edit":
        if (!validIdentifier(action.entryId))
          return yield* controlError("The Oh My Pi assistant edit has no entry id.");
        if (!validIdentifier(action.expectedLeafId))
          return yield* controlError(
            "The Oh My Pi assistant edit requires the expected conversation leaf.",
          );
        if (!validText(action.text))
          return yield* controlError("The edited reply must be non-empty text.");
        wireAction = {
          type: "edit",
          entryId: action.entryId,
          text: action.text,
          expectedLeafId: action.expectedLeafId,
        };
        break;
      default:
        return yield* controlError(
          "This Oh My Pi control action is not available through the extension bridge.",
          "unsupported",
        );
    }
    const turn = yield* Deferred.make<void, PiRpcError>();
    const ready = yield* Deferred.make<void, PiRpcError>();
    const result = yield* Deferred.make<unknown, PiRpcError>();
    serial += 1;
    const entry: PendingControl = {
      id: `${challenge.slice(0, 12)}-${serial}`,
      nativeThreadId,
      action: wireAction,
      turn,
      ready,
      result,
      settled: false,
    };
    if (active === undefined) {
      active = entry;
      Deferred.doneUnsafe(entry.turn, Effect.void);
    } else {
      waiting.push(entry);
    }
    return yield* Effect.gen(function* () {
      yield* Deferred.await(entry.turn);
      if (entry.settled) return yield* controlError("Oh My Pi control was reset.", "reset");
      if (readyId === undefined) {
        readyWaiter = entry;
        yield* Deferred.await(entry.ready);
        if (readyWaiter === entry) readyWaiter = undefined;
      }
      if (entry.settled) return yield* controlError("Oh My Pi control was reset.", "reset");
      const lease = readyId;
      if (lease === undefined)
        return yield* controlError(
          "The Oh My Pi extension control handshake was interrupted.",
          "unavailable",
        );
      readyId = undefined;
      yield* send({
        type: "extension_ui_response",
        id: lease,
        value: encodeJson({
          v: 1,
          id: entry.id,
          nativeThreadId: entry.nativeThreadId,
          action: entry.action,
        }),
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (readyId === undefined) readyId = lease;
          }),
        ),
      );
      return yield* Deferred.await(entry.result);
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(CONTROL_TIMEOUT_MS),
        orElse: () =>
          Effect.fail(
            controlError("Oh My Pi did not answer the extension control request.", "timeout"),
          ),
      }),
      Effect.ensuring(Effect.sync(() => release(entry))),
    );
  });

  const reset = () => {
    const error = controlError("Oh My Pi control was reset.", "reset");
    const entries = [...waiting, ...(active === undefined ? [] : [active])];
    waiting.length = 0;
    active = undefined;
    readyWaiter = undefined;
    for (const entry of entries) {
      if (entry.settled) continue;
      entry.settled = true;
      Deferred.doneUnsafe(entry.turn, Effect.fail(error));
      Deferred.doneUnsafe(entry.ready, Effect.fail(error));
      Deferred.doneUnsafe(entry.result, Effect.fail(error));
    }
  };

  return { env, observe, request, reset };
}
