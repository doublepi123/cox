import * as Effect from "effect/Effect";
import {
  PiRpcError,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiRpcTimeoutError,
} from "@t3tools/provider-pi/server";
import { ompRecord } from "./framing.ts";

type OmpHistoryEntryRead = {
  readonly leafId: string | null;
  readonly entries: ReadonlyArray<unknown>;
};

const invalidResponse = (operation: string, detail: string) =>
  new PiRpcError({ operation, detail });

const visibleHistoryMessage = (entry: PiRpcRecord): boolean => {
  if (entry.type !== "message") return false;
  const message = ompRecord(entry.message);
  if (message.role !== "user" && message.role !== "assistant") return false;
  const content = message.content;
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  return content.some((value) => {
    const block = ompRecord(value);
    return block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0;
  });
};

const nearestVisibleMessageId = (
  entries: ReadonlyArray<unknown>,
  leafId: string | null,
): string | undefined => {
  if (leafId === null) return undefined;
  const byId = new Map<string, PiRpcRecord>();
  for (const value of entries) {
    const entry = ompRecord(value);
    if (typeof entry.id === "string" && entry.id.length > 0) byId.set(entry.id, entry);
  }
  const visited = new Set<string>();
  let current = leafId;
  while (!visited.has(current)) {
    visited.add(current);
    const entry = byId.get(current);
    if (entry === undefined) return undefined;
    if (visibleHistoryMessage(entry)) return current;
    const parentId = entry.parentId;
    if (typeof parentId !== "string") return undefined;
    current = parentId;
  }
  return undefined;
};

const readHistory = (
  connection: PiRpcConnection,
  operation: string,
  timeoutMs: number,
): Effect.Effect<OmpHistoryEntryRead, PiRpcError | PiRpcTimeoutError> =>
  Effect.gen(function* () {
    const page = ompRecord(yield* connection.request({ type: "get_entries" }, timeoutMs));
    const leafId = page.leafId;
    if ((typeof leafId !== "string" && leafId !== null) || !Array.isArray(page.entries))
      return yield* invalidResponse(operation, "Oh My Pi returned an invalid history page.");
    const entries: ReadonlyArray<unknown> = page.entries;
    return { leafId, entries };
  });

export function ompHistoryRequest(
  record: PiRpcRecord,
  connection: PiRpcConnection,
  edit: (input: {
    readonly type: "edit";
    readonly entryId: string;
    readonly text: string;
    readonly expectedLeafId: string;
  }) => Effect.Effect<unknown, PiRpcError>,
  timeoutMs: number,
): Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError> {
  return Effect.gen(function* () {
    const operation = record.type;
    if (operation !== "navigate_tree" && operation !== "edit_assistant_message")
      return yield* new PiRpcError({
        operation: String(operation),
        detail: "Oh My Pi history supports only branch navigation and assistant edits.",
      });
    const entryId = record.entryId;
    if (typeof entryId !== "string" || entryId.length === 0)
      return yield* invalidResponse(operation, "The Oh My Pi history request has no entry id.");
    const expected = record.expectedLeafId;
    if (expected !== undefined && expected !== null && typeof expected !== "string")
      return yield* invalidResponse(
        operation,
        "The Oh My Pi history request has an invalid expected leaf.",
      );
    const replacement = record.text;

    const before = yield* readHistory(connection, operation, timeoutMs);
    if (expected !== undefined && before.leafId !== expected)
      return yield* new PiRpcError({
        operation,
        errorCode: "stale_leaf",
        detail: "The Oh My Pi conversation has moved since it was opened.",
      });

    if (operation === "edit_assistant_message") {
      if (typeof expected !== "string" || expected.length === 0)
        return yield* invalidResponse(
          operation,
          "An Oh My Pi assistant edit requires the expected conversation leaf.",
        );
      if (typeof replacement !== "string")
        return yield* invalidResponse(
          operation,
          "An Oh My Pi assistant edit requires replacement text.",
        );
      const edited = ompRecord(
        yield* edit({
          type: "edit",
          entryId,
          text: replacement,
          expectedLeafId: expected,
        }),
      );
      const editedLeafId = edited.leafId;
      if (typeof editedLeafId !== "string" || editedLeafId.length === 0)
        return yield* invalidResponse(
          operation,
          "Oh My Pi did not return the edited conversation leaf.",
        );
      if (editedLeafId === before.leafId) return { outcome: "unchanged", leafId: before.leafId };
      const navigation = yield* connection.request(
        { type: "navigate_tree", entryId: editedLeafId },
        timeoutMs,
      );
      const result = ompRecord(navigation);
      if (result.cancelled === true || result.aborted === true)
        return { outcome: "cancelled", leafId: before.leafId };
      const after = yield* readHistory(connection, operation, timeoutMs);
      const afterLeafId = after.leafId;
      if (
        afterLeafId === null ||
        (afterLeafId !== editedLeafId &&
          nearestVisibleMessageId(after.entries, afterLeafId) !== editedLeafId)
      )
        return yield* invalidResponse(
          operation,
          "Oh My Pi did not activate the edited conversation branch.",
        );
      return { outcome: "edited", leafId: afterLeafId };
    }

    const navigation = yield* connection.request({ type: "navigate_tree", entryId }, timeoutMs);
    const result = ompRecord(navigation);
    if (result.cancelled === true || result.aborted === true)
      return { outcome: "cancelled", leafId: before.leafId };
    const after = yield* readHistory(connection, operation, timeoutMs);
    return after.leafId === before.leafId
      ? { outcome: "unchanged", leafId: after.leafId }
      : { outcome: "navigated", leafId: after.leafId };
  });
}
