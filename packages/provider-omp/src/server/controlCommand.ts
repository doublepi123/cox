import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  PiRpcError,
  PiRpcTimeoutError,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import { ompRecord } from "./framing.ts";

export const OMP_CONTROL_COMMAND_PREFIX = "cox-omp-control-";

export interface OmpControlCommandOptions {
  readonly send: PiRpcConnection["send"];
  readonly managedPrompts?: () => ReadonlySet<string>;
}

export interface OmpControlCommand {
  readonly command: (
    text: string,
    timeoutMs: number,
  ) => Effect.Effect<string, PiRpcError | PiRpcTimeoutError>;
  readonly observe: (record: PiRpcRecord) => boolean;
  readonly reset: (error?: PiRpcError) => void;
}

interface PendingCommand {
  readonly id: string;
  readonly deferred: Deferred.Deferred<string, PiRpcError>;
  readonly outputs: Array<string>;
  readonly precedingPrompts: ReadonlySet<string>;
  responseReceived: boolean;
  settled: boolean;
}

const commandError = (detail: string) => new PiRpcError({ operation: "omp-command", detail });

const LOOP_CONDITION_PATTERN =
  /^(?:(?:[+-]?\d+(?:\s+(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours))?|(?:\d+[a-z]+)+)\s+)?--(?:while|until)(?=[\s=]|$)/i;

function loopUsesCondition(args: string): boolean {
  const trimmed = args.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "off") return false;
  return LOOP_CONDITION_PATTERN.test(trimmed);
}

export function ompTypedPromptRefusal(message: unknown): string | undefined {
  if (typeof message !== "string" || !message.startsWith("/") || message.length === 1)
    return undefined;
  const parsed = /^\/([^\s:]+)(?:[\s:]([\s\S]*))?$/.exec(message);
  const rawName = parsed?.[1];
  if (rawName === undefined) return undefined;
  const name = rawName.toLowerCase();
  const args = (parsed?.[2] ?? "").trim();
  if (name === "loop" && loopUsesCondition(args))
    return "Loops with a shell condition can only be started from the loop controls.";
  if (name === "text-tools") {
    const arg = args.toLowerCase();
    if (arg === "on" || arg === "off" || arg === "reset")
      return "Text tool calls can only be changed from the text tools controls.";
  }
  return undefined;
}

export function makeOmpControlCommand(options: OmpControlCommandOptions): OmpControlCommand {
  const permit = Semaphore.makeUnsafe(1);
  let active: PendingCommand | undefined;
  let serial = 0;
  const abandoned = new Set<string>();

  const abandon = (pending: PendingCommand): void => {
    abandoned.add(pending.id);
  };

  const settle = (pending: PendingCommand, outcome: Effect.Effect<string, PiRpcError>): void => {
    if (pending.settled) return;
    pending.settled = true;
    if (active === pending) active = undefined;
    Deferred.doneUnsafe(pending.deferred, outcome);
  };

  const blockedByManagedPrompts = (preceding: ReadonlySet<string>): boolean => {
    const pendingPrompts = options.managedPrompts?.();
    return [...preceding].some((promptId) => pendingPrompts?.has(promptId) === true);
  };

  const fail = (pending: PendingCommand, error: PiRpcError): void => {
    abandoned.clear();
    settle(pending, Effect.fail(error));
  };

  const complete = (pending: PendingCommand): void => {
    abandoned.clear();
    settle(pending, Effect.succeed(pending.outputs.join("\n")));
  };

  const command: OmpControlCommand["command"] = (text, timeoutMs) =>
    permit.withPermits(1)(
      Effect.gen(function* () {
        const id = `${OMP_CONTROL_COMMAND_PREFIX}${serial++}`;
        const deferred = yield* Deferred.make<string, PiRpcError>();
        const pending: PendingCommand = {
          id,
          deferred,
          outputs: [],
          precedingPrompts: new Set(options.managedPrompts?.() ?? []),
          responseReceived: false,
          settled: false,
        };
        active = pending;
        const timeout = Number.isFinite(timeoutMs)
          ? Math.max(0, Math.min(Math.trunc(timeoutMs), Number.MAX_SAFE_INTEGER))
          : 30_000;
        const awaited = Deferred.await(deferred).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(timeout),
            orElse: () =>
              Effect.sync(() => abandon(pending)).pipe(
                Effect.andThen(
                  Effect.fail(
                    new PiRpcTimeoutError({ operation: "omp-command", timeoutMs: timeout }),
                  ),
                ),
              ),
          }),
        );
        return yield* options.send({ type: "prompt", id, message: text }).pipe(
          Effect.andThen(awaited),
          Effect.ensuring(
            Effect.sync(() => {
              if (active === pending) active = undefined;
            }),
          ),
        );
      }),
    );

  const observe: OmpControlCommand["observe"] = (record) => {
    const id = typeof record.id === "string" ? record.id : undefined;
    const own = id !== undefined && id.startsWith(OMP_CONTROL_COMMAND_PREFIX);
    const pending = active !== undefined && active.id === id ? active : undefined;
    if (record.type === "response" && own) {
      if (pending !== undefined && !pending.settled) {
        pending.responseReceived = true;
        if (record.success === false) {
          const detail =
            typeof record.error === "string" && record.error.length > 0
              ? record.error
              : "Oh My Pi rejected the command.";
          const errorCode = typeof record.code === "string" ? record.code : undefined;
          fail(
            pending,
            new PiRpcError({
              operation: "omp-command",
              detail,
              ...(errorCode === undefined ? {} : { errorCode }),
            }),
          );
        } else if (record.success === true) {
          if (ompRecord(record.data).agentInvoked === false) complete(pending);
          else pending.responseReceived = true;
        } else if (record.success !== true) {
          fail(pending, commandError("Oh My Pi returned an invalid command response."));
        }
      } else if (id !== undefined && abandoned.has(id)) {
        if (
          record.success !== true ||
          (record.success === true && ompRecord(record.data).agentInvoked === false)
        )
          abandoned.delete(id);
      }
      return true;
    }
    if (record.type === "prompt_result" && own) {
      if (id !== undefined) abandoned.delete(id);
      if (pending !== undefined && !pending.settled) {
        const status = record.status;
        if (status === "completed") complete(pending);
        else if (status === "aborted") fail(pending, commandError("Oh My Pi aborted the command."));
        else if (status === "error") {
          const detail = ompRecord(record.error).message;
          fail(
            pending,
            commandError(
              typeof detail === "string" && detail.length > 0 ? detail : "Oh My Pi command failed.",
            ),
          );
        } else fail(pending, commandError("Oh My Pi returned an invalid command result."));
      }
      return true;
    }
    if (record.type === "command_output") {
      if (active !== undefined && !active.settled && !active.responseReceived) {
        if (blockedByManagedPrompts(active.precedingPrompts)) return false;
        if (abandoned.size > 0) {
          if ((options.managedPrompts?.().size ?? 0) > 0) return false;
          return true;
        }
        const text = typeof record.text === "string" ? record.text : "";
        if (text.length > 0) active.outputs.push(text);
        return true;
      }
    }
    return false;
  };

  const reset: OmpControlCommand["reset"] = (error) => {
    const pending = active;
    if (pending === undefined || pending.settled) return;
    abandon(pending);
    settle(pending, Effect.fail(error ?? commandError("The Oh My Pi session changed.")));
  };

  return { command, observe, reset };
}
