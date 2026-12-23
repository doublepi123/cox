import { assert, it } from "@effect/vitest";
import { EventId, ThreadId, type OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { reactorEventStreamIncludes } from "./EventSink.ts";

const stored = (type: OrchestrationV2StoredEvent["event"]["type"]) =>
  ({
    sequence: 1,
    event: {
      id: EventId.make("event:reactor"),
      type,
      threadId: ThreadId.make("thread:reactor"),
      occurredAt: DateTime.makeUnsafe("2026-12-20T00:00:00.000Z"),
      payload: {},
    },
  }) as OrchestrationV2StoredEvent;

it("skips streaming progress for background reactors", () => {
  assert.isFalse(reactorEventStreamIncludes("withTurnItems", stored("message.updated")));
  assert.isFalse(reactorEventStreamIncludes("withTurnItems", stored("node.updated")));
  assert.isTrue(reactorEventStreamIncludes("withTurnItems", stored("turn-item.updated")));
  assert.isFalse(reactorEventStreamIncludes("lifecycle", stored("turn-item.updated")));
  assert.isTrue(reactorEventStreamIncludes("lifecycle", stored("run.updated")));
  assert.isTrue(reactorEventStreamIncludes("withTurnItems", stored("thread.metadata-updated")));
});
