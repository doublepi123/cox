import {
  NodeId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { compactDynamicToolOutput, htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { recoverOmpHtmlRender } from "./ompHtmlRender.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";

const now = DateTime.makeUnsafe("2026-12-22T00:00:00.000Z");
const threadId = ThreadId.make("thread-html");
const attachmentId = "thread-html-00000000-4000-8000-0000-000000000001-html";
const reference = {
  attachmentId,
  title: "样张",
  height: 297,
  heights: [
    [320, 244],
    [375, 286],
  ],
};
const sampleCommand = `mcp-cox html_render '输入框样张 · 双选状态' 297 --html "$sample"`;
const sampleOutput = `${JSON.stringify({
  htmlRender: reference,
  message: "Shown to the reader above your reply.",
})}\n`;

const base = {
  id: TurnItemId.make("turn-item:omp-html"),
  threadId,
  runId: null,
  nodeId: NodeId.make("node:omp-html"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: {
    driver: ProviderDriverKind.make("omp"),
    nativeId: "call-1",
    strength: "strong" as const,
  },
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: "bash",
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

function commandItem(overrides: Partial<CommandItem> = {}): CommandItem {
  return {
    ...base,
    type: "command_execution",
    input: sampleCommand,
    output: sampleOutput,
    ...overrides,
  };
}

const directCommands: ReadonlyArray<readonly [title: string, input: string]> = [
  ["bash", sampleCommand],
  ["bash", `mcp-cox html-render '样张' 297 --html "<p>ok</p>"`],
  ["bash", `  mcp__cox__html_render --html "$sample" --title '样张'\n`],
  ["bash", `mcp__cox__html-render --html "$sample"`],
  ["bash", `mcp-cox html_render --html '<p>\n  ok\n</p>'`],
  ["bash", `mcp-cox html_render --html "<p>\n  ok\n</p>"`],
  ["powershell", `mcp-cox html_render '样张' 297 --html "$sample"`],
  ["powershell", `mcp__cox__html_render --html "<p>ok</p>"`],
];

const rejectedOverrides: ReadonlyArray<readonly [name: string, overrides: Partial<CommandItem>]> = [
  ["failed status", { status: "failed" }],
  ["running status", { status: "running" }],
  ["interrupted status", { status: "interrupted" }],
  ["nonzero exit code", { exitCode: 1 }],
  ["failure output flag", { outputIndicatesFailure: true }],
  ["broken JSON output", { output: "{broken json" }],
  ["empty output", { output: "" }],
  ["trailing output", { output: `${sampleOutput}trailing` }],
  ["error field", { output: JSON.stringify({ htmlRender: reference, error: "failed" }) }],
  ["error flag", { output: JSON.stringify({ htmlRender: reference, isError: true }) }],
  [
    "incomplete htmlRender",
    { output: JSON.stringify({ htmlRender: { attachmentId, title: "Broken" } }) },
  ],
  [
    "oversized message",
    { output: JSON.stringify({ htmlRender: reference, message: "x".repeat(20_000) }) },
  ],
  ["missing title", { title: null }],
  ["read command", { title: "read" }],
  ["missing native ref", { nativeItemRef: null }],
  [
    "wrong provider driver",
    {
      nativeItemRef: {
        driver: ProviderDriverKind.make("codex"),
        nativeId: "call-1",
        strength: "strong",
      },
    },
  ],
  ["unrelated command", { input: "ls -la" }],
  ["echoed command", { input: "echo mcp-cox html_render 'Title' 297 --html \"$sample\"" }],
  ["grep mention", { input: "grep -n 'mcp-cox html_render' notes.txt" }],
  ["help long flag", { input: "mcp-cox html_render --help" }],
  ["help short flag", { input: "mcp-cox html_render -h" }],
  ["help positional", { input: "mcp-cox html_render help" }],
  ["alternate help flag", { input: "mcp__cox__html_render --help" }],
  ["bare command", { input: "mcp-cox html_render" }],
  ["bare alternate command", { input: "mcp__cox__html_render" }],
  ["global help", { input: "mcp-cox --help html_render" }],
  ["echo expansion", { input: `echo ${sampleCommand}` }],
  ["quoted command", { input: `"${sampleCommand}"` }],
  ["other tool", { input: "mcp-cox html_preview --html '<p>ok</p>'" }],
  ["pipe", { input: `${sampleCommand} | cat` }],
  ["and chain", { input: `${sampleCommand} && echo done` }],
  ["semicolon chain", { input: `${sampleCommand}; echo done` }],
  ["redirect", { input: `${sampleCommand} > rendered.json` }],
  ["stderr redirect", { input: `${sampleCommand} 2>&1` }],
  ["prefixed chain", { input: `cd /tmp && ${sampleCommand}` }],
  ["command substitution", { input: `mcp-cox html_render --html "$(cat page.html)"` }],
  ["backtick substitution", { input: 'mcp-cox html_render --html "`cat page.html`"' }],
  ["trailing command", { input: "mcp-cox html_render --html '<p>ok</p>'\nnext" }],
  ["unclosed quote", { input: "mcp-cox html_render --html '<p>ok</p>" }],
];

const foreignAttachmentIds: ReadonlyArray<string> = [
  "thread-other-00000000-4000-8000-0000-000000000001-html",
  "thread-html-not-a-uuid-html",
  "thread-html-00000000-4000-8000-0000-000000000001-png",
  "thread-html-00000000-4000-8000-0000-000000000001",
  "thread-html-00000000-4000-8000-0000-000000000001-html/../../secret",
  "00000000-4000-8000-0000-000000000001-html",
  "pending-00000000-4000-8000-0000-000000000001-html",
];

const nonTargetAndMalformedShapes: ReadonlyArray<readonly [unknown]> = [
  [null],
  [undefined],
  [42],
  ["mcp-cox html_render"],
  [[]],
  [{}],
  [{ type: "command_execution" }],
  [
    {
      type: "command_execution",
      threadId: "thread-html",
      title: "bash",
      status: "completed",
      nativeItemRef: "omp",
      input: sampleCommand,
      output: sampleOutput,
    },
  ],
  [{ ...commandItem(), nativeItemRef: [] }],
  [{ ...commandItem(), threadId: null }],
  [{ ...commandItem(), input: null }],
  [{ ...commandItem(), output: null }],
  [{ ...commandItem(), status: null }],
  [{ ...commandItem(), title: 123 }],
  [
    {
      ...commandItem(),
      type: "dynamic_tool",
      toolName: "mcp__cox__html_render",
      input: {},
      output: { htmlRender: reference },
    },
  ],
];

describe("recoverOmpHtmlRender", () => {
  it.each(directCommands)("recovers direct %s command %#", (title, input) => {
    const item = commandItem({
      title,
      input,
      description: "render page",
      exitCode: 0,
      outputOmitted: false,
      outputIndicatesFailure: false,
    });
    const recovered = recoverOmpHtmlRender(item);

    expect(recovered).not.toBe(item);
    expect(recovered).toMatchObject({
      id: item.id,
      threadId: item.threadId,
      runId: item.runId,
      nodeId: item.nodeId,
      providerThreadId: item.providerThreadId,
      providerTurnId: item.providerTurnId,
      nativeItemRef: item.nativeItemRef,
      parentItemId: item.parentItemId,
      ordinal: item.ordinal,
      status: "completed",
      title,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      updatedAt: item.updatedAt,
      type: "dynamic_tool",
      toolName: "mcp__cox__html_render",
      input,
      output: { htmlRender: reference },
    });
    expect(recovered).not.toHaveProperty("description");
    expect(recovered).not.toHaveProperty("exitCode");
    expect(recovered).not.toHaveProperty("outputOmitted");
    expect(recovered).not.toHaveProperty("outputIndicatesFailure");
    if (recovered.type !== "dynamic_tool") return;
    const serializedOutput = JSON.stringify(recovered.output);
    expect(serializedOutput).not.toContain("输入框样张");
    expect(serializedOutput).not.toContain("<p>");
    expect(serializedOutput).not.toContain("Shown to the reader");
  });

  it.each(rejectedOverrides)("keeps %s unchanged", (_name, overrides) => {
    const item = commandItem(overrides);
    expect(recoverOmpHtmlRender(item)).toBe(item);
  });

  it.each(foreignAttachmentIds)("rejects attachment id %s", (candidate) => {
    const item = commandItem({
      output: JSON.stringify({
        htmlRender: { ...reference, attachmentId: candidate },
      }),
    });
    expect(recoverOmpHtmlRender(item)).toBe(item);
  });

  it.each(nonTargetAndMalformedShapes)("does not throw on malformed shape %#", (candidate) => {
    expect(recoverOmpHtmlRender(candidate as OrchestrationV2TurnItem)).toBe(candidate);
  });

  it("projects and compacts the recovered tool to the existing wire htmlRender output", () => {
    const item = commandItem({ description: "render", exitCode: 0 });
    const recovered = recoverOmpHtmlRender(item);
    expect(recovered.type).toBe("dynamic_tool");
    if (recovered.type !== "dynamic_tool") return;

    expect(compactDynamicToolOutput(recovered.output, recovered.toolName)).toEqual({
      htmlRender: reference,
    });
    const wire = projectTurnItemForWire(recovered);
    expect(wire).toMatchObject({
      type: "dynamic_tool",
      toolName: "mcp__cox__html_render",
      input: sampleCommand,
      output: { htmlRender: reference },
      outputOmitted: true,
    });
    if (wire.type !== "dynamic_tool") return;
    expect(wire.input).toBe(sampleCommand);
    expect(htmlRenderFromToolItem({ toolName: wire.toolName, output: wire.output })).toEqual(
      reference,
    );
    const serializedOutput = JSON.stringify(wire.output);
    expect(serializedOutput).not.toContain("输入框样张");
    expect(serializedOutput).not.toContain("Shown to the reader");
  });

  it("keeps ordinary command execution projection unchanged", () => {
    const item = commandItem({ input: "ls -la", output: "total 0\n" });
    expect(recoverOmpHtmlRender(item)).toBe(item);
    expect(projectTurnItemForWire(item)).toMatchObject({
      type: "command_execution",
      input: "ls -la",
      outputOmitted: true,
    });
  });
});
