import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { createConnection, type Socket } from "node:net";
import type { ThreadActivity } from "./threadActivity.ts";

const addressPattern = /^cocode-ui-[0-9a-f-]{36}$/u;
const incomingLimit = 64 * 1024;
const outgoingLimit = 16 * 1024;
const handshake = Schema.decodeUnknownOption(
  Schema.Struct({ ok: Schema.Literal(true), version: Schema.Literal(1) }),
);
const stop = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.Literal("stop"), threadId: ThreadId }),
);

function parseLine(line: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return undefined;
    throw error;
  }
}

export const makeCoCodeAndroidLink = Effect.fnUntraced(function* (input: {
  readonly addressFile: string;
  readonly onReady: () => void;
  readonly onStop: (threadId: ThreadId) => void;
}) {
  const fs = yield* FileSystem.FileSystem;
  let ready: Socket | undefined;
  let delay = 1_000;
  let warned = false;

  const connect = (name: string) =>
    Effect.callback<void>((resume) => {
      const socket = createConnection({ path: "\0" + name });
      let pending = Buffer.alloc(0);
      socket.setTimeout(5_000, () => socket.destroy());
      socket.once("connect", () => socket.write('{"op":"cox_link","version":1}\n'));
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        if (ready === socket) ready = undefined;
        resume(Effect.void);
      });
      socket.on("data", (chunk: Buffer) => {
        let offset = 0;
        while (offset < chunk.length && !socket.destroyed) {
          const newline = chunk.indexOf(10, offset);
          const end = newline === -1 ? chunk.length : newline;
          if (pending.length + end - offset > incomingLimit) {
            socket.destroy();
            return;
          }
          const line = Buffer.concat([pending, chunk.subarray(offset, end)]);
          if (newline === -1) {
            pending = line;
            return;
          }
          pending = Buffer.alloc(0);
          offset = end + 1;
          const value = parseLine(line);
          if (ready !== socket) {
            if (handshake(value)._tag === "None") {
              socket.destroy();
              return;
            }
            ready = socket;
            delay = 1_000;
            warned = false;
            socket.setTimeout(0);
            input.onReady();
          } else {
            const command = stop(value);
            if (command._tag === "Some") input.onStop(command.value.threadId);
          }
        }
      });
      return Effect.sync(() => {
        if (ready === socket) ready = undefined;
        socket.destroy();
      });
    });

  const run = Effect.forever(
    Effect.gen(function* () {
      const name = yield* fs.readFileString(input.addressFile).pipe(
        Effect.map((address) => address.trim()),
        Effect.orElseSucceed(() => ""),
      );
      if (addressPattern.test(name)) yield* connect(name);
      if (!warned) {
        warned = true;
        yield* Effect.logWarning("CoCode Android activity link unavailable; retrying");
      }
      const next = delay;
      delay = Math.min(delay * 2, 60_000);
      yield* Effect.sleep(next);
    }),
  );

  return {
    run,
    send(activity: ThreadActivity) {
      const socket = ready;
      if (socket === undefined || socket.destroyed) return false;
      let line = JSON.stringify(activity) + "\n";
      if (Buffer.byteLength(line) >= outgoingLimit) {
        line =
          JSON.stringify({
            ...activity,
            title: Array.from(activity.title).slice(0, 1000).join(""),
            tool: activity.tool === null ? null : Array.from(activity.tool).slice(0, 1000).join(""),
          }) + "\n";
      }
      if (Buffer.byteLength(line) >= outgoingLimit) return false;
      if (socket.writableLength >= incomingLimit) {
        socket.destroy();
        return false;
      }
      socket.write(line);
      return true;
    },
  };
});
