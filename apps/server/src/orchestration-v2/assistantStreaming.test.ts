import { describe, expect, it } from "vite-plus/test";
import { MessageId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import { makeAssistantStreamingFilter, splitBufferedAssistantText } from "./assistantStreaming.ts";

describe("V2 assistant streaming", () => {
  it("keeps code fences intact", () => {
    expect(splitBufferedAssistantText("Intro\n\n```ts\nx()\n\n")).toEqual({
      ready: "Intro\n\n",
      rest: "```ts\nx()\n\n",
    });
    expect(splitBufferedAssistantText("```ts\nx()\n```\nrest")).toEqual({
      ready: "```ts\nx()\n```\n",
      rest: "rest",
    });
    expect(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  y()")).toEqual({
      ready: "Intro\n\n",
      rest: "- ```ts\n  x()\n\n  y()",
    });
    expect(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  ```\nrest")).toEqual({
      ready: "Intro\n\n- ```ts\n  x()\n\n  ```\n",
      rest: "rest",
    });
    expect(splitBufferedAssistantText("Intro\n\n1. ~~~ts\n   x()\n\n   y()")).toEqual({
      ready: "Intro\n\n",
      rest: "1. ~~~ts\n   x()\n\n   y()",
    });
    expect(splitBufferedAssistantText("Intro\n\n-\t```ts\n    x()\n\n\t```\nrest")).toEqual({
      ready: "Intro\n\n-\t```ts\n    x()\n\n\t```\n",
      rest: "rest",
    });
    expect(splitBufferedAssistantText("- ```\n  x\n```\n\nbody\n```\nafter")).toEqual({
      ready: "- ```\n  x\n```\n\nbody\n```\n",
      rest: "after",
    });
    expect(splitBufferedAssistantText("Intro\n\n    - ```\n    output\n\nAfter\n\n")).toEqual({
      ready: "Intro\n\n    - ```\n    output\n\nAfter\n\n",
      rest: "",
    });
  });
});

it("holds a streamed section heading until its content has a boundary", () => {
  expect(splitBufferedAssistantText("Intro\n\n## Results\n\n")).toEqual({
    ready: "Intro\n\n",
    rest: "## Results\n\n",
  });
  expect(splitBufferedAssistantText("**Results**\n\nBody\n\nNext")).toEqual({
    ready: "**Results**\n\nBody\n\n",
    rest: "Next",
  });
});

it("flushes completed paragraphs separated by carriage-return line endings", () => {
  expect(splitBufferedAssistantText("Intro\r\rBody")).toEqual({
    ready: "Intro\r\r",
    rest: "Body",
  });
  expect(splitBufferedAssistantText("Intro\r\nBody\r\n\r")).toEqual({
    ready: "Intro\r\nBody\r\n\r",
    rest: "",
  });
  // A trailing CR may still receive its LF, so it is not a boundary yet.
  expect(splitBufferedAssistantText("Intro\r")).toEqual({ ready: "", rest: "Intro\r" });
  expect(splitBufferedAssistantText("Intro\r\nBody\r\n\r\nNext")).toEqual({
    ready: "Intro\r\nBody\r\n\r\n",
    rest: "Next",
  });
});

it("delivers a CRLF only once both of its characters arrived", () => {
  const filter = makeAssistantStreamingFilter("paragraph");
  const createdAt = DateTime.makeUnsafe(0);
  const snapshot = (text: string) =>
    ({
      type: "message.updated",
      driver: ProviderDriverKind.make("codex"),
      message: {
        createdBy: "agent",
        creationSource: "provider",
        id: MessageId.make("message:crlf"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        role: "assistant",
        text,
        attachments: [],
        streaming: true,
        createdAt,
        updatedAt: createdAt,
      },
    }) satisfies ProviderAdapter.ProviderAdapterV2Event;
  expect(filter(snapshot("Intro\r"), 0)).toBeNull();
  expect(filter(snapshot("Intro\r\nBody"), 500)).toBeNull();
  const delivered = filter(snapshot("Intro\r\nBody\r\n\r"), 1_000);
  expect(delivered?.type === "message.updated" ? delivered.message.text : null).toBe(
    "Intro\r\nBody\r\n\r",
  );
});
