import { describe, expect, it } from "vite-plus/test";

import { parseHandoff } from "./omoHandoff.logic";

describe("parseHandoff", () => {
  it("parses a leading handoff and keeps trailing Markdown as the body", () => {
    const text = [
      "Ask: Design the proxy",
      "For you: **2/2 已完成**，All checks passed.",
      "Now: No tasks left",
      "Next: No tasks left",
      "",
      "## Full plan",
      "",
      "Keep the existing routes.",
    ].join("\n");

    expect(parseHandoff(text)).toEqual({
      ask: "Design the proxy",
      task: undefined,
      goal: undefined,
      progress: "**2/2 已完成**，All checks passed.",
      now: "No tasks left",
      next: "No tasks left",
      before: "",
      body: "\n## Full plan\n\nKeep the existing routes.",
    });
  });

  const longTask = `Review ${"long-path-".repeat(12)}`;
  const fencedPrefix = [
    "## Notes",
    "",
    "```ts",
    "const value = 1;",
    "Ask: fake For you: fake Now: fake Next: fake",
    "```",
  ].join("\n");
  const alertPrefix = "> [!WARNING]\n> Careful with the migration.\n\nIntro paragraph.\n\n";

  it.each(["\n", "\n\n"])("accepts prefix Markdown separated by %j", (separator) => {
    const text = `I checked the logs.${separator}Ask: Fix it For you: Tests pass. Now: Reviewing Next: Merging\n\nAfterword`;
    expect(parseHandoff(text)).toMatchObject({
      ask: "Fix it",
      progress: "Tests pass.",
      now: "Reviewing",
      next: "Merging",
      before: `I checked the logs.${separator}`,
      body: "\nAfterword",
    });
  });

  it.each([
    [
      "bullets, bold labels, full-width colons, and mixed separators",
      "- **Ask**：Ship the change — wanted: Keep it safe | For you: **3/3 已完成**, Done. Now: Idle Next: Release",
      {
        ask: "Ship the change",
        goal: "Keep it safe",
        progress: "**3/3 已完成**, Done.",
        now: "Idle",
        next: "Release",
      },
    ],
    [
      "inline bold Task and For you labels on one line",
      `**Task:** ${longTask} — **For you**：Tests passed. Now: Checking logs Next: Publish`,
      { task: longTask, progress: "Tests passed.", now: "Checking logs", next: "Publish" },
    ],
    [
      "ask, task, goal, and progress separately",
      "Ask: Original request\nTask: Subtask\nWanted: Goal\nFor you: Progress\nNow: Current\nNext: Next step",
      {
        ask: "Original request",
        task: "Subtask",
        goal: "Goal",
        progress: "Progress",
        now: "Current",
        next: "Next step",
      },
    ],
    [
      "Task as progress when For you is absent",
      "Task: Running checks Now: Waiting Next: Done",
      { task: undefined, progress: "Running checks", now: "Waiting", next: "Done" },
    ],
    [
      "a leading handoff after up to three indentation spaces",
      "   Ask: Indented twice For you: Done Now: Idle Next: Ship",
      { ask: "Indented twice", progress: "Done", now: "Idle", next: "Ship", before: "" },
    ],
    [
      "a handoff across CRLF prefix and trailing Markdown",
      "Lead paragraph\r\n\r\nAsk: Audit For you: Done. Now: Idle Next: Done\r\n\r\n## Details\r\n",
      {
        ask: "Audit",
        progress: "Done.",
        now: "Idle",
        next: "Done",
        before: "Lead paragraph\r\n\r\n",
        body: "\r\n## Details\r\n",
      },
    ],
    [
      "a handoff after fake labels inside code and a closing fence",
      `${fencedPrefix}\n\nAsk: Real\nFor you: Done\nNow: Idle\nNext: Ship\n\nBody`,
      {
        ask: "Real",
        progress: "Done",
        now: "Idle",
        next: "Ship",
        before: `${fencedPrefix}\n\n`,
        body: "\nBody",
      },
    ],
    [
      "a handoff after a blockquote ends with a blank line",
      "> Quoted note\n\nAsk: Real For you: Done Now: Idle Next: Ship",
      { ask: "Real", progress: "Done", now: "Idle", next: "Ship", before: "> Quoted note\n\n" },
    ],
    [
      "a later handoff after an earlier incomplete candidate",
      "Ask: Not a complete handoff For you: draft\nAsk: Real\nFor you: Done\nNow: Idle\nNext: Ship",
      {
        ask: "Real",
        progress: "Done",
        now: "Idle",
        next: "Ship",
        before: "Ask: Not a complete handoff For you: draft\n",
      },
    ],
    [
      "an inline handoff after a leading alert and paragraph",
      `${alertPrefix}Ask: Apply migration wanted: Keep data For you: Done Now: Idle Next: Ship`,
      {
        ask: "Apply migration",
        goal: "Keep data",
        progress: "Done",
        now: "Idle",
        next: "Ship",
        before: alertPrefix,
      },
    ],
  ])("parses %s", (_, text, expected) => {
    expect(parseHandoff(text)).toMatchObject(expected);
  });

  it.each([
    ["a backtick fenced code block", "```text", "```"],
    ["a tilde fenced code block", "~~~text", "~~~"],
  ])("does not match a handoff inside %s", (_, open, close) => {
    const text = [
      "Prefix",
      "",
      open,
      "Ask: example For you: tests Now: ready Next: publish",
      close,
    ].join("\n");
    expect(parseHandoff(text)).toBeNull();
  });

  it.each(["    ", "\t"])("does not match a handoff inside indented code with %j", (indent) => {
    expect(
      parseHandoff(`${indent}Ask: example For you: tests Now: ready Next: publish`),
    ).toBeNull();
  });

  it.each([
    ["empty input", ""],
    ["ordinary Markdown", "Just a normal reply."],
    ["ordinary prose", "Ask a question\nTask is done"],
    [
      "a word that only starts like a label",
      "Asking: example For you: tests Now: ready Next: publish",
    ],
    [
      "an inline handoff after prefix text",
      "Lead text Ask: example For you: tests Now: ready Next: publish",
    ],
    ["a missing Next", "Ask: Fix it For you: Done Now: Idle"],
    ["a missing For you", "Ask: Is this ready? Now: checking Next: publish"],
    ["a missing For you and Now", "Ask: Fix it Next: Ship"],
    ["a missing Now", "Ask: Fix it For you: Done Next: Ship"],
    ["out-of-order labels", "Ask: Fix it Now: checking For you: Done Next: Ship"],
    ["duplicate labels", "Ask: Fix it For you: Done For you: Done again Now: Idle Next: Ship"],
    ["an empty Ask value", "Ask: For you: Done Now: Idle Next: Ship"],
    ["a heading in a value", "Ask: Intro\n# Heading\nFor you: Done Now: Idle Next: Ship"],
    ["fenced code in a value", "Ask: Intro\n```\ncode\n```\nFor you: Done Now: Idle Next: Ship"],
    ["an unclosed fence", "```\nAsk: example For you: tests Now: ready Next: publish"],
    [
      "a shorter fence inside a longer one",
      "~~~~\nAsk: still code For you: tests Now: ready Next: publish\n~~~\nAsk: still code For you: tests Now: ready Next: publish",
    ],
    [
      "a lazy blockquote continuation",
      "> Quoted note\nAsk: example For you: tests Now: ready Next: publish",
    ],
    ["a single-line blockquote", "> Ask: example For you: tests Now: ready Next: publish"],
    ["a multi-line blockquote", "> Ask: example\n> For you: tests\n> Now: ready\n> Next: publish"],
    [
      "a fake Ask before a quoted example",
      "Ask: Is this complete?\n> Ask: example\nFor you: tests\nNow: ready\nNext: publish",
    ],
    [
      "a fake Ask before a fenced example",
      "Ask: Is this complete?\n```text\nAsk: example\n```\nFor you: tests\nNow: ready\nNext: publish",
    ],
  ])("keeps %s as Markdown", (_, text) => {
    expect(parseHandoff(text)).toBeNull();
  });
});
