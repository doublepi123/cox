import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import {
  PiRpcError,
  PiRpcTimeoutError,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import { ompHistoryRequest } from "./history.ts";

type HistoryRequest = (
  record: PiRpcRecord,
  timeoutMs: number | undefined,
) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>;

const makeConnection = Effect.fnUntraced(function* (handle: HistoryRequest) {
  const requests: Array<{ readonly record: PiRpcRecord; readonly timeoutMs: number | undefined }> =
    [];
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const connection: PiRpcConnection = {
    send: () => Effect.void,
    request: (record, timeoutMs) => {
      requests.push({ record, timeoutMs });
      return handle(record, timeoutMs);
    },
    events,
    exited: Effect.succeed(0),
    terminate: Effect.void,
  };
  return { connection, requests };
});

const assistantEntry = {
  type: "message",
  id: "assistant-1",
  parentId: "user-1",
  message: { role: "assistant", content: [{ type: "text", text: "Answer" }] },
};

const userEntry = {
  type: "message",
  id: "user-1",
  parentId: null,
  message: { role: "user", content: "Question" },
};

const input = {
  type: "edit",
  entryId: "assistant-1",
  text: "Edited",
  expectedLeafId: "assistant-1",
} as const;

describe("ompHistoryRequest", () => {
  it.effect("translates navigation to the re-read leaf and passes the timeout", () =>
    Effect.gen(function* () {
      let leafId = "assistant-1";
      const fake = yield* makeConnection((record) => {
        if (record.type === "get_entries")
          return Effect.succeed({ entries: [userEntry, assistantEntry], leafId });
        if (record.type === "navigate_tree") {
          leafId = String(record.entryId);
          return Effect.succeed({ cancelled: false });
        }
        return Effect.fail(new PiRpcError({ operation: String(record.type) }));
      });
      const edit = () => Effect.die(new Error("Edit must not run for navigation"));
      const result = yield* ompHistoryRequest(
        {
          type: "navigate_tree",
          entryId: "branch-2",
          expectedLeafId: "assistant-1",
          intent: "resume",
        },
        fake.connection,
        edit,
        4321,
      );
      expect(result).toEqual({ outcome: "navigated", leafId: "branch-2" });
      expect(fake.requests.map(({ record }) => record.type)).toEqual([
        "get_entries",
        "navigate_tree",
        "get_entries",
      ]);
      expect(fake.requests[1]?.record).toEqual({ type: "navigate_tree", entryId: "branch-2" });
      expect(fake.requests.map(({ timeoutMs }) => timeoutMs)).toEqual([4321, 4321, 4321]);
    }),
  );

  it.effect("reports an already active navigation as unchanged", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection((record) =>
        Effect.succeed(
          record.type === "get_entries"
            ? { entries: [userEntry, assistantEntry], leafId: "assistant-1" }
            : { cancelled: false },
        ),
      );
      const result = yield* ompHistoryRequest(
        { type: "navigate_tree", entryId: "assistant-1", expectedLeafId: "assistant-1" },
        fake.connection,
        () => Effect.die(new Error("Edit must not run for navigation")),
        1000,
      );
      expect(result).toEqual({ outcome: "unchanged", leafId: "assistant-1" });
    }),
  );

  it.effect("maps raw OMP cancellation and branch summary aborts without re-reading", () =>
    Effect.gen(function* () {
      for (const raw of [
        { cancelled: true },
        { cancelled: false, aborted: true },
        { cancelled: true, aborted: true },
      ]) {
        const fake = yield* makeConnection((record) =>
          Effect.succeed(
            record.type === "get_entries"
              ? { entries: [userEntry, assistantEntry], leafId: "assistant-1" }
              : raw,
          ),
        );
        const result = yield* ompHistoryRequest(
          { type: "navigate_tree", entryId: "branch-2", expectedLeafId: "assistant-1" },
          fake.connection,
          () => Effect.die(new Error("Edit must not run for navigation")),
          1000,
        );
        expect(result).toEqual({ outcome: "cancelled", leafId: "assistant-1" });
        expect(fake.requests.map(({ record }) => record.type)).toEqual([
          "get_entries",
          "navigate_tree",
        ]);
      }
    }),
  );

  it.effect("rejects navigation when the expected leaf moved before the mutation", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection(() =>
        Effect.succeed({ entries: [userEntry, assistantEntry], leafId: "moved-leaf" }),
      );
      const error = yield* ompHistoryRequest(
        { type: "navigate_tree", entryId: "branch-2", expectedLeafId: "assistant-1" },
        fake.connection,
        () => Effect.die(new Error("Edit must not run for navigation")),
        1000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error._tag).toBe("PiRpcError");
      if (error._tag !== "PiRpcError") return;
      expect(error.errorCode).toBe("stale_leaf");
      expect(fake.requests.map(({ record }) => record.type)).toEqual(["get_entries"]);
    }),
  );

  it.effect("verifies an explicit null expected leaf", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection((record) =>
        Effect.succeed(
          record.type === "get_entries" ? { entries: [], leafId: null } : { cancelled: false },
        ),
      );
      const result = yield* ompHistoryRequest(
        { type: "navigate_tree", entryId: "assistant-1", expectedLeafId: null },
        fake.connection,
        () => Effect.die(new Error("Edit must not run for navigation")),
        1000,
      );
      expect(result).toEqual({ outcome: "unchanged", leafId: null });
    }),
  );

  it.effect("edits through the callback, keeps the old entry, and activates the new leaf", () =>
    Effect.gen(function* () {
      const entries: Array<PiRpcRecord> = [userEntry, assistantEntry];
      let leafId = "assistant-1";
      const editInputs: Array<Parameters<Parameters<typeof ompHistoryRequest>[2]>[0]> = [];
      const fake = yield* makeConnection((record) => {
        if (record.type === "get_entries") return Effect.succeed({ entries, leafId });
        if (record.type === "navigate_tree") {
          leafId = String(record.entryId);
          return Effect.succeed({ cancelled: false });
        }
        return Effect.fail(new PiRpcError({ operation: String(record.type) }));
      });
      const result = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        (value) => {
          editInputs.push(value);
          entries.push({
            type: "message",
            id: "assistant-edited",
            parentId: "user-1",
            message: { role: "assistant", content: "Edited" },
          });
          return Effect.succeed({ leafId: "assistant-edited" });
        },
        2000,
      );
      expect(result).toEqual({ outcome: "edited", leafId: "assistant-edited" });
      expect(editInputs).toEqual([input]);
      expect(fake.requests.map(({ record }) => record.type)).toEqual([
        "get_entries",
        "navigate_tree",
        "get_entries",
      ]);
      expect(fake.requests[1]?.record).toEqual({
        type: "navigate_tree",
        entryId: "assistant-edited",
      });
      expect(entries[1]).toEqual(assistantEntry);
    }),
  );

  it.effect("reports an unchanged callback leaf without navigating", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection(() =>
        Effect.succeed({ entries: [userEntry, assistantEntry], leafId: "assistant-1" }),
      );
      const result = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => Effect.succeed({ leafId: "assistant-1" }),
        2000,
      );
      expect(result).toEqual({ outcome: "unchanged", leafId: "assistant-1" });
      expect(fake.requests.map(({ record }) => record.type)).toEqual(["get_entries"]);
    }),
  );

  it.effect("rejects a stale edit before calling the callback", () =>
    Effect.gen(function* () {
      let edits = 0;
      const fake = yield* makeConnection(() =>
        Effect.succeed({ entries: [userEntry, assistantEntry], leafId: "moved-leaf" }),
      );
      const error = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => {
          edits += 1;
          return Effect.succeed({ leafId: "assistant-edited" });
        },
        2000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error._tag).toBe("PiRpcError");
      if (error._tag !== "PiRpcError") return;
      expect(error.errorCode).toBe("stale_leaf");
      expect(edits).toBe(0);
      expect(fake.requests.map(({ record }) => record.type)).toEqual(["get_entries"]);
    }),
  );

  it.effect("keeps the old leaf when an edit activation is cancelled", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection((record) =>
        Effect.succeed(
          record.type === "get_entries"
            ? { entries: [userEntry, assistantEntry], leafId: "assistant-1" }
            : { cancelled: false, aborted: true },
        ),
      );
      const result = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => Effect.succeed({ leafId: "assistant-edited" }),
        2000,
      );
      expect(result).toEqual({ outcome: "cancelled", leafId: "assistant-1" });
      expect(fake.requests.map(({ record }) => record.type)).toEqual([
        "get_entries",
        "navigate_tree",
      ]);
    }),
  );

  it.effect("accepts a metadata leaf descended from the edited assistant", () =>
    Effect.gen(function* () {
      const entries: Array<PiRpcRecord> = [userEntry, assistantEntry];
      let leafId = "assistant-1";
      const fake = yield* makeConnection((record) => {
        if (record.type === "get_entries") return Effect.succeed({ entries, leafId });
        if (record.type === "navigate_tree") {
          entries.push({
            type: "model_preset",
            id: "model-preset-1",
            parentId: String(record.entryId),
            preset: "default",
          });
          leafId = "model-preset-1";
          return Effect.succeed({ cancelled: false });
        }
        return Effect.fail(new PiRpcError({ operation: String(record.type) }));
      });
      const result = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => {
          entries.push({
            type: "message",
            id: "assistant-edited",
            parentId: "user-1",
            message: { role: "assistant", content: "Edited" },
          });
          return Effect.succeed({ leafId: "assistant-edited" });
        },
        2000,
      );
      expect(result).toEqual({ outcome: "edited", leafId: "model-preset-1" });
      expect(fake.requests.map(({ record }) => record.type)).toEqual([
        "get_entries",
        "navigate_tree",
        "get_entries",
      ]);
    }),
  );

  it.effect("rejects a metadata leaf whose nearest visible message is unrelated", () =>
    Effect.gen(function* () {
      const entries: Array<PiRpcRecord> = [userEntry, assistantEntry];
      let leafId = "assistant-1";
      const fake = yield* makeConnection((record) => {
        if (record.type === "get_entries") return Effect.succeed({ entries, leafId });
        if (record.type === "navigate_tree") {
          entries.push(
            {
              type: "message",
              id: "assistant-other",
              parentId: "user-1",
              message: { role: "assistant", content: "Other" },
            },
            {
              type: "model_preset",
              id: "other-preset",
              parentId: "assistant-other",
              preset: null,
            },
          );
          leafId = "other-preset";
          return Effect.succeed({ cancelled: false });
        }
        return Effect.fail(new PiRpcError({ operation: String(record.type) }));
      });
      const error = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => {
          entries.push({
            type: "message",
            id: "assistant-edited",
            parentId: "user-1",
            message: { role: "assistant", content: "Edited" },
          });
          return Effect.succeed({ leafId: "assistant-edited" });
        },
        2000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error._tag).toBe("PiRpcError");
      if (error._tag !== "PiRpcError") return;
      expect(error.detail).toContain("edited conversation branch");
      expect(fake.requests.map(({ record }) => record.type)).toEqual([
        "get_entries",
        "navigate_tree",
        "get_entries",
      ]);
    }),
  );

  it.effect("rejects an edit whose new branch was not activated", () =>
    Effect.gen(function* () {
      const fake = yield* makeConnection((record) =>
        Effect.succeed(
          record.type === "get_entries"
            ? { entries: [userEntry, assistantEntry], leafId: "assistant-1" }
            : { cancelled: false },
        ),
      );
      const error = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        fake.connection,
        () => Effect.succeed({ leafId: "assistant-edited" }),
        2000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error._tag).toBe("PiRpcError");
      if (error._tag !== "PiRpcError") return;
      expect(error.detail).toContain("edited conversation branch");
    }),
  );

  it.effect("propagates callback failures and malformed callback results", () =>
    Effect.gen(function* () {
      const page = { entries: [userEntry, assistantEntry], leafId: "assistant-1" };
      const failing = yield* makeConnection(() => Effect.succeed(page));
      const failure = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        failing.connection,
        () => Effect.fail(new PiRpcError({ operation: "edit", detail: "Rejected" })),
        2000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(failure._tag).toBe("PiRpcError");
      if (failure._tag !== "PiRpcError") return;
      expect(failure.detail).toBe("Rejected");
      expect(failing.requests.map(({ record }) => record.type)).toEqual(["get_entries"]);

      const malformed = yield* makeConnection(() => Effect.succeed(page));
      const invalid = yield* ompHistoryRequest(
        {
          type: "edit_assistant_message",
          entryId: "assistant-1",
          text: "Edited",
          expectedLeafId: "assistant-1",
        },
        malformed.connection,
        () => Effect.succeed({ leafId: 7 }),
        2000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(invalid._tag).toBe("PiRpcError");
      expect(malformed.requests.map(({ record }) => record.type)).toEqual(["get_entries"]);
    }),
  );

  it.effect("rejects unsupported requests, malformed pages, and preserves timeouts", () =>
    Effect.gen(function* () {
      let calls = 0;
      const untouched = yield* makeConnection(() => {
        calls += 1;
        return Effect.succeed({ entries: [], leafId: null });
      });
      const unsupported = yield* ompHistoryRequest(
        { type: "continue_from_leaf", expectedLeafId: "assistant-1" },
        untouched.connection,
        () => Effect.die(new Error("Edit must not run")),
        1000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(unsupported._tag).toBe("PiRpcError");
      expect(calls).toBe(0);

      const malformed = yield* makeConnection(() => Effect.succeed({ leafId: "assistant-1" }));
      const invalid = yield* ompHistoryRequest(
        { type: "navigate_tree", entryId: "assistant-1" },
        malformed.connection,
        () => Effect.die(new Error("Edit must not run")),
        1000,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(invalid._tag).toBe("PiRpcError");

      const timeout = new PiRpcTimeoutError({ operation: "get_entries", timeoutMs: 5 });
      const slow = yield* makeConnection(() => Effect.fail(timeout));
      const timedOut = yield* ompHistoryRequest(
        { type: "navigate_tree", entryId: "assistant-1" },
        slow.connection,
        () => Effect.die(new Error("Edit must not run")),
        5,
      ).pipe(Effect.asVoid, Effect.flip);
      expect(timedOut).toBe(timeout);
    }),
  );
});
