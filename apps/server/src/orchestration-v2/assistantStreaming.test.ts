import { describe, expect, it } from "vite-plus/test";
import { splitBufferedAssistantText } from "./assistantStreaming.ts";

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
