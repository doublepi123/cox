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
const evalInput = {
  language: "js",
  code: "print(await cox.html_render({html:omoPreview,title:'样张',height:297}))",
  reset: false,
  timeout: 30,
  title: "展示样张",
};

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
type DynamicToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

function commandItem(overrides: Partial<CommandItem> = {}): CommandItem {
  return {
    ...base,
    type: "command_execution",
    input: sampleCommand,
    output: sampleOutput,
    ...overrides,
  };
}

function evalItem(overrides: Partial<DynamicToolItem> = {}): DynamicToolItem {
  return {
    ...base,
    type: "dynamic_tool",
    title: "eval",
    toolName: "eval",
    input: evalInput,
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

const evalCalls: ReadonlyArray<readonly [language: string, code: string]> = [
  ["js", "print(await cox.html_render({html:omoPreview,title:'样张',height:297}))"],
  ["js", "return cox.html_render({ html: '<p>ok</p>', title: '样张', height: 297 });"],
  ["js", "await cox.html_render({html: `<p>// not a comment</p>`, title: '样张', height: 297})"],
  ["javascript", "await cox.html_render({html:'<p>ok</p>',title:'样张',height:297})"],
  ["py", "print(await cox.html_render(html='<p>ok</p>', title='样张', height=297))"],
  ["py", 'print(await cox.html_render({"html":page,"title":"样张","height":297}))'],
  ["py", 'await cox.html_render(\n  html="""<p># ok</p>""",\n  title=\'样张\',\n  height=297,\n)'],
  ["python", "cox.html_render(html='<p>ok</p>', title='样张', height=297)"],
];

const rejectedEvalOverrides: ReadonlyArray<
  readonly [name: string, overrides: Partial<DynamicToolItem>]
> = [
  ["failed status", { status: "failed" }],
  ["running status", { status: "running" }],
  ["interrupted status", { status: "interrupted" }],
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
  ["preview tool", { toolName: "html_preview" }],
  ["other eval tool", { toolName: "eval_other" }],
  ["non-object input", { input: JSON.stringify(evalInput) }],
  ["numeric code", { input: { ...evalInput, code: 123 } }],
  ["missing language", { input: { code: evalInput.code, title: "展示样张" } }],
  ["unsupported language", { input: { ...evalInput, language: "rb" } }],
  [
    "extra field",
    { output: JSON.stringify({ htmlRender: reference, message: "ok", extra: true }) },
  ],
  ["non-string message", { output: JSON.stringify({ htmlRender: reference, message: 123 }) }],
  ["missing htmlRender", { output: JSON.stringify({ message: "ok" }) }],
  [
    "preview output",
    {
      output: JSON.stringify({
        width: 320,
        contentHeight: 244,
        consoleMessages: [],
        screenshot: { mimeType: "image/png", data: "", width: 320, height: 244 },
      }),
    },
  ],
  ["object output", { output: { htmlRender: reference } }],
  [
    "oversized multibyte JSON",
    { output: JSON.stringify({ htmlRender: reference, message: "样".repeat(8_193) }) },
  ],
];

const rejectedEvalCodes: ReadonlyArray<readonly [language: string, code: string]> = [
  ["js", "const page = await cox.html_render({html:'<p>ok</p>',title:'样张',height:297})"],
  ["js", "console.log(await cox.html_render({html:'<p>ok</p>',title:'样张',height:297}))"],
  ["js", "await Promise.all([cox.html_render({html:'<p>ok</p>',title:'样张',height:297})])"],
  ["js", "await cox.html_preview({html:'<p>ok</p>'})"],
  ["js", "await cox.html_render_extra({html:'<p>ok</p>',title:'样张',height:297})"],
  ["js", "await notcox.html_render({html:'<p>ok</p>',title:'样张',height:297})"],
  ["js", "\"await cox.html_render({html:'<p>ok</p>',title:'样张',height:297})\""],
  ["js", "// await cox.html_render({html:'<p>ok</p>',title:'样张',height:297})"],
  ["js", "await cox.html_render({html:'<p>ok</p>',title:'样张',height:297}) // trailing"],
  ["js", "await cox.html_render({html:'<p>ok</p>',title:'样张',height:297}); print('done')"],
  ["js", "await cox.html_render({html:'<p>ok</p>', title: /* c */ '样张', height:297})"],
  ["js", "await cox.html_render({html:'<p>ok</p>',title:'样张',height:297}"],
  ["js", "await cox.html_render()"],
  ["js", "await cox.html_render(html='<p>ok</p>', title='样张', height=297)"],
  ["py", "await cox.html_render({html:'<p>ok</p>',title:'样张',height:297})"],
  ["py", "await cox.html_render('<p>ok</p>')"],
  ["py", "# await cox.html_render(html='<p>ok</p>', title='样张', height=297)"],
  ["py", "\"await cox.html_render(html='<p>ok</p>', title='样张', height=297)\""],
  ["py", "result = cox.html_render(html='<p>ok</p>', title='样张', height=297)"],
  [
    "py",
    "async def f():\n  return await cox.html_render(html='<p>ok</p>', title='样张', height=297)",
  ],
  ["py", "await cox.html_preview(html='<p>ok</p>')"],
  ["py", "await cox.html_render(html='<p>ok</p>', title='样张', height=297) # trailing"],
  ["py", "await cox.html_render(html='''<p>ok</p>', title='样张', height=297)"],
  ["py", "await cox.html_render(html='<p>ok</p>', title='样张', height=297, # comment\n)"],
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

  it.each(evalCalls)("recovers direct %s eval call %#", (language, code) => {
    const input = { ...evalInput, language, code };
    const item = evalItem({ input });
    const recovered = recoverOmpHtmlRender(item);

    expect(recovered).not.toBe(item);
    expect(recovered).toMatchObject({
      ...item,
      type: "dynamic_tool",
      toolName: "mcp__cox__html_render",
      output: { htmlRender: reference },
    });
    if (recovered.type !== "dynamic_tool") return;
    expect(recovered.input).toBe(item.input);
  });

  it.each(rejectedEvalOverrides)("keeps eval item with %s unchanged", (_name, overrides) => {
    const item = evalItem(overrides);
    expect(recoverOmpHtmlRender(item)).toBe(item);
  });

  it.each(rejectedEvalCodes)("rejects eval %s code %#", (language, code) => {
    const item = evalItem({ input: { ...evalInput, language, code } });
    expect(recoverOmpHtmlRender(item)).toBe(item);
  });

  it.each(foreignAttachmentIds)("rejects attachment id %s", (candidate) => {
    const command = commandItem({
      output: JSON.stringify({
        htmlRender: { ...reference, attachmentId: candidate },
      }),
    });
    expect(recoverOmpHtmlRender(command)).toBe(command);
    const evalCandidate = evalItem({
      output: JSON.stringify({
        htmlRender: { ...reference, attachmentId: candidate },
        message: "ok",
      }),
    });
    expect(recoverOmpHtmlRender(evalCandidate)).toBe(evalCandidate);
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

  it("projects and compacts the recovered eval tool to the existing wire htmlRender output", () => {
    const item = evalItem({ outputOmitted: true });
    const recovered = recoverOmpHtmlRender(item);
    expect(recovered.type).toBe("dynamic_tool");
    if (recovered.type !== "dynamic_tool") return;
    expect(recovered).not.toHaveProperty("outputOmitted");
    expect(compactDynamicToolOutput(recovered.output, recovered.toolName)).toEqual({
      htmlRender: reference,
    });
    const wire = projectTurnItemForWire(recovered);
    expect(wire).toMatchObject({
      type: "dynamic_tool",
      title: "eval",
      toolName: "mcp__cox__html_render",
      input: evalInput,
      output: { htmlRender: reference },
      outputOmitted: true,
    });
    if (wire.type !== "dynamic_tool") return;
    expect(htmlRenderFromToolItem({ toolName: wire.toolName, output: wire.output })).toEqual(
      reference,
    );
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

  it("keeps a non-direct eval call as a plain eval tool on the wire", () => {
    const item = evalItem({
      input: {
        ...evalInput,
        code: "console.log(await cox.html_render({html:'<p>ok</p>',title:'样张',height:297}))",
      },
    });
    expect(recoverOmpHtmlRender(item)).toBe(item);
    const wire = projectTurnItemForWire(item);
    expect(wire).toMatchObject({
      type: "dynamic_tool",
      title: "eval",
      toolName: "eval",
      input: item.input,
      output: { htmlRender: reference },
      outputOmitted: true,
    });
    if (wire.type !== "dynamic_tool") return;
    expect(
      htmlRenderFromToolItem({ toolName: wire.toolName, output: wire.output }),
    ).toBeUndefined();
  });
});
