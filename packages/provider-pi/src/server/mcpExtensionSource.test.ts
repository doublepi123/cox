// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import {
  PI_T3_COMPACTION_EXTENSION_SOURCE,
  PI_T3_COMPACTION_POINT_COMMAND,
  PI_T3_COMPACTION_POINT_STATUS,
  PI_T3_INLINE_CONTEXT_COMMAND,
  PI_T3_PREPARED_COMPACTION_COMMAND,
} from "./mcpExtensionSource.ts";
import { loadMcpBridge, mcpExtensionScript } from "./mcpBridge.testkit.ts";
import {
  OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";

type RequestHook = (
  event: { payload: unknown },
  ctx: { model: { provider: string; id?: string; api?: string } },
) => Record<string, unknown> | undefined;

interface SkillCommand {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo: { readonly path: string };
}

type CommandHandler = (args: string) => Promise<void>;

type InputHook = (
  event: { text: string; images?: ReadonlyArray<unknown> },
  ctx: { ui: { notify: (message: string, level: string) => void } },
) => Promise<{ action: string; text: string; images?: ReadonlyArray<unknown> } | undefined>;

async function loadHooks(
  commands: ReadonlyArray<SkillCommand> = [],
  argv: ReadonlyArray<string> = [],
  toolPolicy?: {
    mode: string;
    cwd: string;
    tools: ReadonlyArray<{ name: string; sourceInfo?: { source: string; path: string } }>;
    fs: {
      realpath: (path: string) => Promise<string>;
      lstat: (path: string) => Promise<object>;
      stat: (path: string) => Promise<{
        isFile: () => boolean;
        nlink: number;
        isDirectory: () => boolean;
      }>;
    };
  },
) {
  const handlers = new Map<string, unknown>();
  await mcpExtensionScript.runInNewContext({
    process: {
      env: toolPolicy ? { T3_PI_RUNTIME_MODE: toolPolicy.mode } : {},
      argv,
      platform: NodePath.sep === "\\" ? "win32" : "posix",
      cwd: () => toolPolicy?.cwd,
    },
    Buffer,
    NodeFSP: toolPolicy?.fs ?? NodeFSP,
    NodeOS,
    NodePath,
    NodeURL,
    stripFrontmatter: (content: string) => content,
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        handlers.set(`/${name}`, options.handler),
      getCommands: () => commands,
      getAllTools: () => toolPolicy?.tools,
    },
  });
  return handlers;
}

describe("Pi orchestration prompt section", () => {
  it("keeps OMO's native-first override in both sectioned and forced prompts", async () => {
    const bridge = await loadMcpBridge({
      orchestrationInstructions: OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
      bridgeInstructions: "OMO native tools first; Cox only when explicitly requested.",
    });
    const hook = bridge.handlers.get("before_agent_start")!;
    const sections: Record<string, string> = {};
    await hook(
      { systemPrompt: "base", systemPromptOptions: { sections } },
      { ui: { notify: assert.fail } },
    );
    assert.include(sections.cox_orchestration!, "OMO's native `task`");
    assert.include(sections.cox_orchestration!, "OMO native tools first");
    assert.notInclude(sections.cox_orchestration!, "Pi without one uses Cox delegation");
    const forced = await hook({ systemPrompt: "base" }, { ui: { notify: assert.fail } });
    assert.include(forced!.systemPrompt, "report its original error");
  });
  it("routes delegation according to the active Pi tools on each turn", async () => {
    const bridge = await loadMcpBridge();
    const sections: Record<string, string> = {};
    const start = () =>
      bridge.handlers.get("before_agent_start")!(
        { systemPrompt: "base", systemPromptOptions: { sections } },
        { ui: { notify: assert.fail } },
      );
    assert.isUndefined(await start());
    assert.include(sections.cox_orchestration!, t3CodeOrchestrationSections(false)[0]!);

    bridge.restoreActiveTools([...bridge.getActiveTools(), "subagent"]);
    await start();
    assert.include(sections.cox_orchestration!, t3CodeOrchestrationSections(true)[0]!);
  });
  it("appends native runtime guidance when its full prompt replacement bypasses section rendering", async () => {
    const bridge = await loadMcpBridge({
      orchestrationInstructions: OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
      appendSystemPrompt: true,
    });
    const result = await bridge.handlers.get("before_agent_start")!(
      { systemPrompt: "OMO full prompt", systemPromptOptions: { sections: {} } },
      { ui: { notify: assert.fail } },
    );
    assert.include(result!.systemPrompt, "OMO full prompt");
    assert.include(result!.systemPrompt, "OMO's native `task`");
  });
  it.each([
    {
      name: "on Pi builds without prompt sections",
      events: [
        { systemPrompt: "base" },
        { systemPrompt: "base", systemPromptOptions: {} },
        { systemPrompt: "base", systemPromptOptions: { sections: null } },
      ],
    },
    {
      name: "when an earlier extension forces the system prompt",
      events: [
        {
          systemPrompt: "forced",
          systemPromptOptions: { sections: {}, forceSystemPrompt: "forced" },
        },
      ],
    },
  ])("appends guidance $name", async ({ events }) => {
    const bridge = await loadMcpBridge();
    const hook = bridge.handlers.get("before_agent_start")!;
    for (const event of events) {
      const result = await hook(event, { ui: { notify: assert.fail } });
      assert.isDefined(result);
      assert.isTrue(result!.systemPrompt.startsWith(`${event.systemPrompt}\n\n`));
      assert.include(result!.systemPrompt, "orchestrator_capabilities");
      assert.include(result!.systemPrompt, "mcp__cox__delegate_task");
      assert.include(result!.systemPrompt, "task, not prompt");
      assert.include(
        result!.systemPrompt,
        "Never invent native task or silently switch delegation tools",
      );
    }
  });
});

describe("Pi project trust", () => {
  it.each([
    { name: "a trusted folder", trusted: true, argv: [], notices: 0 },
    { name: "an untrusted folder", trusted: false, argv: [], notices: 1 },
    { name: "--no-approve", trusted: false, argv: ["--approve", "-na"], notices: 0 },
  ])("sends $notices trust notice per session for $name", async ({ trusted, argv, notices }) => {
    const sent: string[] = [];
    const ctx = {
      cwd: "/repo",
      isProjectTrusted: () => trusted,
      ui: { notify: (message: string) => sent.push(message) },
    };
    // Pi reruns extension factories on session replacement without asking about trust again.
    for (const _session of [1, 2]) {
      const handlers = (await loadHooks([], ["node", "pi", ...argv])) as Map<
        string,
        (event: unknown, ctx: unknown) => unknown
      >;
      for (const _turn of [1, 2]) await handlers.get("before_agent_start")!({}, ctx);
    }
    assert.equal(sent.length, notices * 2);
    for (const message of sent)
      assert.include(message, "for /repo because the folder is not trusted");
  });
});

describe("Pi image media types", () => {
  it("relabels a mislabelled image already in history before each model call", async () => {
    const handlers = (await loadHooks()) as Map<
      string,
      (event: {
        messages: ReadonlyArray<unknown>;
      }) => { messages: ReadonlyArray<unknown> } | undefined
    >;
    const png = "iVBORw0KGgoAAAANSUhEUg==";
    const jpeg = "/9j/4AAQSkZJRg==";
    const history = [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/jpeg" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Provider error" }] },
      { role: "user", content: [{ type: "text", text: "Say hi." }] },
    ];

    const result = handlers.get("context")!({ messages: history });

    assert.deepEqual(result?.messages, [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/png" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      history[1],
      history[2],
    ]);
    assert.isUndefined(handlers.get("context")!({ messages: [history[1], history[2]] }));
  });
});

describe("Pi MCP tool results", () => {
  it("exposes raw authenticated calls with script output and error status", async () => {
    const requests: Array<{
      readonly method: string;
      readonly params?: { readonly name: string; readonly arguments: Record<string, unknown> };
    }> = [];
    const bridge: {
      readonly callTool: (
        name: string,
        args: Record<string, unknown>,
        signal: AbortSignal,
      ) => Promise<unknown>;
    } = await mcpExtensionScript.runInNewContext({
      process: { env: { T3_MCP_URL: "http://fixture.invalid/mcp", T3_MCP_BEARER_TOKEN: "token" } },
      AbortSignal,
      NodePath,
      pi: { on: () => {}, registerTool: () => {} },
      fetch: async (
        _url: string,
        input: { readonly body: string; readonly signal: AbortSignal },
      ) => {
        input.signal.throwIfAborted();
        const request = JSON.parse(input.body) as (typeof requests)[number];
        requests.push(request);
        return new Response(
          JSON.stringify({
            result:
              request.method === "tools/list"
                ? { tools: [] }
                : {
                    content: [{ type: "text", text: "Schedule rejected" }],
                    structuredContent: { rejected: true },
                    isError: true,
                    _meta: { private: true },
                  },
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
    });
    const output = await bridge.callTool(
      "schedule_task",
      { prompt: "Check" },
      new AbortController().signal,
    );
    assert.deepEqual(output, {
      content: [{ type: "text", text: "Schedule rejected" }],
      structuredContent: {
        content: [{ type: "text", text: "Schedule rejected" }],
        structuredContent: { rejected: true },
        isError: true,
      },
      isError: true,
    });
    assert.equal(requests.at(-1)?.method, "tools/call");
    assert.deepEqual(requests.at(-1)?.params, {
      name: "schedule_task",
      arguments: { prompt: "Check" },
    });
  });

  it("returns mixed screenshot blocks and typed script output without repeating structured text", async () => {
    const content = [
      { type: "text", text: "Browser screenshot" },
      { type: "image", data: "AAAA", mimeType: "image/png", _meta: { private: true } },
      { type: "text", text: "Screenshot captured" },
    ] as const;
    const result = { content, structuredContent: { count: 2 }, _meta: { private: true } };
    const bridge = await loadMcpBridge({ modern: true, result });
    const tool = bridge.tools.find((tool) => tool.name === "mcp__cox__preview_snapshot")!;
    const output = await tool.execute("snapshot", {});
    assert.deepEqual(output.content, [
      content[0],
      { type: "image", data: "AAAA", mimeType: "image/png" },
      content[2],
    ]);
    assert.deepEqual(output.structuredContent, { content, structuredContent: { count: 2 } });
    assert.deepEqual(tool.outputSchema, {
      type: "object",
      properties: {
        content: { type: "array", items: { type: "object" } },
        structuredContent: { type: "object", properties: { count: { type: "number" } } },
        isError: { type: "boolean" },
        _meta: { type: "object" },
      },
      required: ["content"],
    });
  });

  it.each([false, true])(
    "preserves image-only results and error status, isError=%s",
    async (isError) => {
      const image = { type: "image", data: "AAAA", mimeType: "image/png" };
      const result = { content: [image], isError };
      const bridge = await loadMcpBridge({ result });
      const output = await bridge.tools[0]!.execute("image", {});
      assert.deepEqual(output.content[0], image);
      assert.equal(output.content.length, isError ? 2 : 1);
      if (isError) assert.include(output.content[1]?.text ?? "", "returned an error");
      assert.equal(output.isError, isError ? true : undefined);
      assert.equal(output.details.isError, output.isError);
      assert.deepEqual(output.structuredContent, result);
    },
  );

  it("uses structured output as model text when content is empty", async () => {
    const result = { content: [], structuredContent: { count: 2 } };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("structured", {});
    assert.deepEqual(output.content, [{ type: "text", text: '{"count":2}' }]);
    assert.deepEqual(output.structuredContent, result);
  });
});

describe("Pi MCP tool exposure", () => {
  const discoveryContext = {
    model: { api: "anthropic-messages" },
    ui: { notify: () => undefined },
  };

  it.each(["builtin:tool-search", "<builtin:tool-search>"])(
    "keeps orchestration active and optional tools searchable with %s",
    async (path) => {
      const bridge = await loadMcpBridge({
        modern: true,
        toolSearchAvailable: true,
        toolSearchSource: { source: "builtin", path },
      });
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
      const start = bridge.handlers.get("before_agent_start");
      assert.isDefined(start);
      const prompt = await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
      assert.include(prompt?.systemPrompt ?? "", "orchestrator_capabilities");
      assert.equal(bridge.servers.length, 0);
      assert.equal(bridge.tools.length, 4);
      assert.deepEqual(bridge.getActiveTools(), [
        "read",
        "tool_search",
        "mcp__cox__orchestrator_capabilities",
        "mcp__cox__delegate_task",
        "mcp__cox__task_status",
      ]);
      assert.isTrue(bridge.getHealth().coxOrchestrationReady);
      assert.equal(
        bridge.getHealth().tools.find((tool) => tool.name === "mcp__cox__preview_snapshot")?.status,
        "searchable",
      );
      assert.deepEqual(
        bridge.tools
          .filter((tool) => tool.exposure !== "hidden")
          .map((tool) => [tool.name, tool.exposure]),
        [
          ["mcp__cox__orchestrator_capabilities", "direct"],
          ["mcp__cox__delegate_task", "direct"],
          ["mcp__cox__task_status", "direct"],
          ["mcp__cox__preview_snapshot", "deferred"],
        ],
      );
      assert.deepEqual(
        bridge.tools.filter((tool) => tool.exposure === "hidden").map((tool) => tool.name),
        [],
      );
      const result = await bridge.tools
        .find((tool) => tool.name === "mcp__cox__preview_snapshot")!
        .execute("call-1", { depth: 2 });
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.equal(bridge.requests.at(-1)?.method, "tools/call");
    },
  );

  it.each(["anthropic-messages", "openai-responses", "openai-completions"])(
    "activates the core tools before requests using %s",
    async (api) => {
      const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
      await bridge.handlers.get("session_start")!(
        { systemPrompt: "" },
        { ...discoveryContext, model: { api } },
      );
      assert.notInclude(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
      await bridge.handlers.get("model_select")!(
        { systemPrompt: "" },
        { ...discoveryContext, model: { api } },
      );
      for (const name of ["orchestrator_capabilities", "delegate_task", "task_status"]) {
        assert.include(bridge.getActiveTools(), "mcp__cox__" + name);
      }
      assert.equal(
        bridge.getActiveTools().includes("mcp__cox__preview_snapshot"),
        api === "openai-completions",
      );
    },
  );

  it.each(["session_start", "model_select", "session_tree", "before_agent_start"])(
    "retries connection before reconciling at %s",
    async (hook) => {
      const bridge = await loadMcpBridge({
        modern: true,
        toolSearchAvailable: true,
        connectFailures: 1,
      });
      assert.equal(bridge.tools.length, 0);
      assert.isFalse(bridge.getHealth().connected);
      await bridge.handlers.get(hook)!(
        { systemPrompt: "" },
        { ...discoveryContext, model: { api: "openai-completions" } },
      );
      assert.isTrue(bridge.getHealth().coxOrchestrationReady);
      assert.equal(
        bridge.getActiveTools().includes("mcp__cox__preview_snapshot"),
        hook !== "session_start",
      );
      assert.equal(bridge.requests.filter((request) => request.method === "initialize").length, 2);
    },
  );

  it("retries a failed catalog load and reports connection warnings without claiming readiness", async () => {
    const bridge = await loadMcpBridge({ modern: true, listFailures: 2 });
    const notices: string[] = [];
    const ctx = { ...discoveryContext, ui: { notify: (message: string) => notices.push(message) } };
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, ctx);
    assert.isFalse(bridge.getHealth().available);
    assert.equal(notices.length, 1);
    assert.include(notices[0]!, "Fixture catalog unavailable");
    await bridge.handlers.get("before_agent_start")!({ systemPrompt: "" }, ctx);
    assert.isTrue(bridge.getHealth().coxOrchestrationReady);
  });

  it("restores Anthropic core tools after tree navigation and before a turn", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    for (const hook of ["session_tree", "before_agent_start"]) {
      bridge.restoreActiveTools(["read"]);
      await bridge.handlers.get(hook)!({ systemPrompt: "" }, discoveryContext);
      assert.isTrue(bridge.getHealth().coxOrchestrationReady);
      assert.equal(bridge.getActiveTools().length, 5);
    }
  });

  it("reconciles readiness after native post-start loadout changes using the selected model", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    await bridge.handlers.get("model_select")!(
      { systemPrompt: "" },
      {
        ...discoveryContext,
        model: { api: "openai-completions" },
      },
    );
    bridge.restoreActiveTools(["read"]);
    assert.isFalse(bridge.getHealth().available);
    await bridge.ensureReady();
    assert.isTrue(bridge.getHealth().coxOrchestrationReady);
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
  });

  it("restores Cox tools after native asynchronous MCP catalog refreshes without activating exclusions or replacements", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__cox__delegate_task",
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    bridge.restoreActiveTools(["read", "tool_search"]);
    await bridge.handlers.get("context")!({ systemPrompt: "" }, discoveryContext);
    assert.include(bridge.getActiveTools(), "mcp__cox__orchestrator_capabilities");
    bridge.restoreActiveTools(["read", "tool_search"]);
    assert.isTrue(bridge.activateLazyTool("mcp__cox__orchestrator_capabilities"));
    assert.isTrue(bridge.activateLazyTool("mcp__cox__preview_snapshot"));
    assert.isFalse(bridge.activateLazyTool("mcp__cox__delegate_task"));
    bridge.setBridgeSourcePath("/replacement.ts");
    bridge.restoreActiveTools(["read"]);
    assert.isFalse(bridge.activateLazyTool("mcp__cox__orchestrator_capabilities"));
    assert.isFalse(bridge.activateLazyTool("unrelated_tool"));
  });

  it.each([
    { source: "extension", path: "builtin:tool-search" },
    { source: "extension", path: "<builtin:tool-search>" },
    { source: "builtin", path: "/extension/tool-search.ts" },
  ])("does not trust a forged search source %j", async (toolSearchSource) => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      toolSearchSource,
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.notInclude(bridge.getActiveTools(), "tool_search");
    assert.isTrue(bridge.tools.every((tool) => tool.exposure === "direct"));
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
    assert.isTrue(bridge.getHealth().coxOrchestrationReady);
  });

  it("falls back to explicit declarations when registered search cannot activate", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsActivation: (name) => name !== "tool_search",
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.isFalse(bridge.getHealth().searchReady);
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
    assert.isTrue(bridge.tools.every((tool) => tool.exposure === "direct"));
  });

  it("reconciles when search disappears and returns without dropping selected tools", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    const event = { systemPrompt: "" };
    await bridge.handlers.get("session_start")!(event, discoveryContext);
    bridge.setToolSearch(false);
    bridge.restoreActiveTools(["read"]);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    assert.isTrue(bridge.tools.every((tool) => tool.exposure === "direct"));
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
    bridge.setToolSearch(true, { source: "builtin", path: "<builtin:tool-search>" });
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.equal(
      bridge.tools.find((tool) => tool.name === "mcp__cox__preview_snapshot")?.exposure,
      "deferred",
    );
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
  });

  it("distinguishes explicit exclusions from missing, replaced and inactive tools", async () => {
    const excluded = await loadMcpBridge({
      modern: true,
      allowsTool: (name) => name !== "mcp__cox__delegate_task",
    });
    await excluded.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.isTrue(excluded.getHealth().available);
    assert.isFalse(excluded.getHealth().coxOrchestrationReady);
    assert.equal(
      excluded.getHealth().tools.find((tool) => tool.name === "mcp__cox__delegate_task")?.status,
      "excluded",
    );
    const inactive = await loadMcpBridge({
      modern: true,
      allowsActivation: (name) => name !== "mcp__cox__delegate_task",
    });
    await inactive.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.isFalse(inactive.getHealth().available);
    assert.equal(
      inactive.getHealth().tools.find((tool) => tool.name === "mcp__cox__delegate_task")?.status,
      "inactive",
    );
    inactive.setBridgeSourcePath("/replacement.ts");
    assert.equal(inactive.getHealth().tools[0]?.status, "replaced");
    const missing = await loadMcpBridge({ catalogNames: ["delegate_task"] });
    await missing.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.isFalse(missing.getHealth().available);
    assert.equal(
      missing.getHealth().tools.find((tool) => tool.name === "mcp__cox__task_status")?.status,
      "missing-catalog",
    );
  });

  it("reports tools hidden by native configuration as excluded without bypassing it", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      allowsActivation: (name) => name !== "mcp__cox__delegate_task",
      toolExposure: (name) => (name === "mcp__cox__delegate_task" ? "hidden" : undefined),
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.isTrue(bridge.getHealth().available);
    assert.isFalse(bridge.getHealth().coxOrchestrationReady);
    assert.equal(
      bridge.getHealth().tools.find((tool) => tool.name === "mcp__cox__delegate_task")?.status,
      "excluded",
    );
    assert.notInclude(bridge.getActiveTools(), "mcp__cox__delegate_task");
  });

  it.each(["tool_search", "mcp__cox__preview_snapshot", "mcp__cox__delegate_task"])(
    "does not bypass user exclusions for %s",
    async (excluded) => {
      const bridge = await loadMcpBridge({
        modern: true,
        toolSearchAvailable: true,
        allowsTool: (name) => name !== excluded,
      });
      for (const hook of ["session_start", "model_select", "session_tree", "before_agent_start"]) {
        await bridge.handlers.get(hook)!({ systemPrompt: "" }, discoveryContext);
        assert.notInclude(bridge.getActiveTools(), excluded);
        assert.isTrue(bridge.getHealth().available);
      }
    },
  );

  it("keeps the startup model's eager tools out of the thread model's first turn", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__cox__delegate_task",
    });
    const event = { systemPrompt: "" };
    const gatewayContext = { model: { api: "openai-completions" }, ui: { notify: assert.fail } };
    await bridge.handlers.get("session_start")!(event, gatewayContext);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    await bridge.handlers.get("before_agent_start")!(event, discoveryContext);
    assert.notInclude(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
    assert.notInclude(bridge.getActiveTools(), "mcp__cox__delegate_task");
    assert.include(bridge.getActiveTools(), "tool_search");
  });

  it("restores gateway declarations after model switches and older tree loadouts without excluded tools", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__cox__delegate_task",
    });
    const event = { systemPrompt: "" };
    await bridge.handlers.get("session_start")!(event, discoveryContext);
    const gatewayContext = { model: { api: "openai-completions" }, ui: { notify: assert.fail } };
    await bridge.handlers.get("model_select")!(event, gatewayContext);
    bridge.restoreActiveTools(["read", "mcp__cox__task_status"]);
    await bridge.handlers.get("session_tree")!(event, gatewayContext);
    assert.deepEqual(bridge.getActiveTools(), [
      "read",
      "mcp__cox__task_status",
      "tool_search",
      "mcp__cox__orchestrator_capabilities",
      "mcp__cox__preview_snapshot",
    ]);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    assert.equal(
      bridge.tools.find((tool) => tool.name === "mcp__cox__preview_snapshot")?.exposure,
      "deferred",
    );
    assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
  });

  it.each(["legacy Pi", "disabled tool search"])(
    "keeps tool execution available with %s",
    async (mode) => {
      const bridge = await loadMcpBridge({
        modern: mode !== "legacy Pi",
        toolSearchAvailable: mode === "disabled tool search",
        toolSearchDisabled: mode === "disabled tool search",
      });
      const start = bridge.handlers.get("session_start");
      await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
      assert.include(bridge.getActiveTools(), "mcp__cox__preview_snapshot");
      assert.equal(bridge.tools.filter((tool) => tool.exposure !== "hidden").length, 4);
      assert.isTrue(
        bridge.tools
          .filter((tool) => tool.exposure !== "hidden")
          .every((tool) => tool.exposure === undefined || tool.exposure === "direct"),
      );
      const tool = bridge.tools.find((tool) => tool.name === "mcp__cox__preview_snapshot");
      assert.isDefined(tool);
      const controller = new AbortController();
      const result = await tool!.execute("call-1", { depth: 2 }, controller.signal);
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.strictEqual(bridge.transports.at(-1)?.signal, controller.signal);
      assert.equal(bridge.transports.at(-1)?.url, "http://fixture.invalid/mcp");
      assert.equal(bridge.transports.at(-1)?.authorization, "Bearer fixture-token");
      assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))), {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "preview_snapshot", arguments: { depth: 2 } },
      });
      assert.isUndefined(tool?.promptSnippet);
      assert.isUndefined(tool?.promptGuidelines);
    },
  );
});

describe("Pi MCP tool schemas", () => {
  it.each([{ type: "object" }, {}])(
    "declares empty properties on object schemas that omit them: %j",
    async (inputSchema) => {
      const bridge = await loadMcpBridge({ inputSchema });
      assert.isAbove(bridge.tools.length, 0);
      for (const tool of bridge.tools) {
        assert.deepEqual(tool.parameters, { type: "object", properties: {} });
      }
    },
  );

  it("keeps declared properties and other schema keywords", async () => {
    const inputSchema = {
      type: "object",
      properties: { depth: { type: "number" } },
      required: ["depth"],
      additionalProperties: false,
    };
    const bridge = await loadMcpBridge({ inputSchema });
    for (const tool of bridge.tools) {
      assert.deepEqual(tool.parameters, inputSchema);
    }
  });
});

describe("Pi tool discovery permissions", () => {
  it("auto-accepts only built-in edits with a verified workspace destination", async () => {
    const cwd = NodePath.resolve("fixture-workspace");
    const existing = NodePath.join(cwd, "existing file.ts");
    const unverified = NodePath.join(cwd, "unverified.ts");
    const unresolved = NodePath.join(cwd, "unresolved.ts");
    const outside = NodePath.resolve("fixture-outside", "file.ts");
    const missing = () => Object.assign(new Error("Fixture path missing"), { code: "ENOENT" });
    const tools = [
      { name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } },
      { name: "write", sourceInfo: { source: "builtin", path: "builtin:write" } },
      { name: "read", sourceInfo: { source: "builtin", path: "builtin:read" } },
    ];
    const handlers = await loadHooks([], [], {
      mode: "auto-accept-edits",
      cwd,
      tools,
      fs: {
        realpath: async (path: string) => {
          if (path === cwd || path === existing) return path;
          if (path === unverified) return outside;
          throw missing();
        },
        lstat: async (path) => {
          if (path === existing || path === unresolved) return {};
          throw missing();
        },
        stat: async () => ({ isFile: () => true, nlink: 1, isDirectory: () => true }),
      },
    });
    const hook = handlers.get("tool_call") as (
      event: { toolName: string; input: unknown },
      ctx: { cwd: string; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: true } | undefined>;
    let confirmations = 0;
    const ctx = {
      cwd,
      ui: {
        confirm: async () => {
          confirmations++;
          return false;
        },
      },
    };
    assert.isUndefined(
      await hook({ toolName: "edit", input: { path: "@existing\u00a0file.ts" } }, ctx),
    );
    assert.isUndefined(await hook({ toolName: "write", input: { path: "new/nested.ts" } }, ctx));
    assert.isUndefined(await hook({ toolName: "read", input: { path: existing } }, ctx));
    assert.equal(confirmations, 0);
    assert.isTrue((await hook({ toolName: "edit", input: { path: unverified } }, ctx))?.block);
    assert.isTrue((await hook({ toolName: "write", input: {} }, ctx))?.block);
    assert.isTrue((await hook({ toolName: "write", input: { path: unresolved } }, ctx))?.block);
    tools[0] = { name: "edit", sourceInfo: { source: "local", path: "replacement.ts" } };
    assert.isTrue((await hook({ toolName: "edit", input: { path: existing } }, ctx))?.block);
    assert.equal(confirmations, 4);
  });

  it("checks every legacy and current Pi edit and write destination before auto-accepting", async () => {
    const cwd = NodePath.resolve("fixture-workspace");
    const legacy = NodePath.join(cwd, "existing file.ts");
    const literal = NodePath.join(cwd, "@existing\u00a0file.ts");
    const unicodeLiteral = NodePath.join(cwd, "existing\u00a0file.ts");
    const literalOnly = NodePath.join(cwd, "@literal\u00a0only.ts");
    const outside = NodePath.resolve("fixture-outside", "file.ts");
    const missing = () => Object.assign(new Error("Fixture path missing"), { code: "ENOENT" });
    const tools = [
      { name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } },
      { name: "write", sourceInfo: { source: "builtin", path: "builtin:write" } },
    ];
    const safeExisting = new Set([cwd, legacy, literalOnly]);
    const unsafeExisting = new Set([literal, unicodeLiteral]);
    const handlers = await loadHooks([], [], {
      mode: "auto-accept-edits",
      cwd,
      tools,
      fs: {
        realpath: async (path: string) => {
          if (safeExisting.has(path)) return path;
          if (unsafeExisting.has(path)) return outside;
          throw missing();
        },
        lstat: async (path) => {
          if (safeExisting.has(path) || unsafeExisting.has(path)) return {};
          throw missing();
        },
        stat: async () => ({ isFile: () => true, nlink: 1, isDirectory: () => true }),
      },
    });
    const hook = handlers.get("tool_call") as (
      event: { toolName: string; input: unknown },
      ctx: { cwd: string; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: true } | undefined>;
    let confirmations = 0;
    const ctx = {
      cwd,
      ui: {
        confirm: async () => {
          confirmations++;
          return false;
        },
      },
    };
    assert.isTrue(
      (await hook({ toolName: "edit", input: { path: "@existing\u00a0file.ts" } }, ctx))?.block,
    );
    assert.isTrue(
      (await hook({ toolName: "write", input: { path: "@existing\u00a0file.ts" } }, ctx))?.block,
    );
    assert.isTrue(
      (await hook({ toolName: "edit", input: { path: "existing\u00a0file.ts" } }, ctx))?.block,
    );
    assert.isTrue(
      (await hook({ toolName: "write", input: { path: "existing\u00a0file.ts" } }, ctx))?.block,
    );
    assert.equal(confirmations, 4);
    assert.isUndefined(
      await hook({ toolName: "edit", input: { path: "@literal\u00a0only.ts" } }, ctx),
    );
    assert.equal(confirmations, 4);
  });

  it("auto-accepts safe file URLs and verifies every decoded edit candidate", async () => {
    const cwd = NodePath.resolve("fixture-workspace");
    const safe = NodePath.join(cwd, "existing file.ts");
    const composed = NodePath.join(cwd, "caf\u00e9.ts");
    const decomposed = NodePath.join(cwd, "cafe\u0301.ts");
    const straight = NodePath.join(cwd, "user's.ts");
    const curly = NodePath.join(cwd, "user\u2019s.ts");
    const outside = NodePath.resolve("fixture-outside", "file.ts");
    const missing = () => Object.assign(new Error("Fixture path missing"), { code: "ENOENT" });
    const tools = [{ name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } }];
    const safeExisting = new Set([cwd, safe, composed, straight]);
    const unsafeExisting = new Set([decomposed, curly]);
    const handlers = await loadHooks([], [], {
      mode: "auto-accept-edits",
      cwd,
      tools,
      fs: {
        realpath: async (path: string) => {
          if (safeExisting.has(path)) return path;
          if (unsafeExisting.has(path)) return outside;
          throw missing();
        },
        lstat: async (path) => {
          if (safeExisting.has(path) || unsafeExisting.has(path)) return {};
          throw missing();
        },
        stat: async () => ({ isFile: () => true, nlink: 1, isDirectory: () => true }),
      },
    });
    const hook = handlers.get("tool_call") as (
      event: { toolName: string; input: unknown },
      ctx: { cwd: string; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: true } | undefined>;
    let confirmations = 0;
    const ctx = {
      cwd,
      ui: {
        confirm: async () => {
          confirmations++;
          return false;
        },
      },
    };
    assert.isUndefined(
      await hook({ toolName: "edit", input: { path: NodeURL.pathToFileURL(safe).href } }, ctx),
    );
    assert.equal(confirmations, 0);
    assert.isTrue(
      (await hook({ toolName: "edit", input: { path: NodeURL.pathToFileURL(composed).href } }, ctx))
        ?.block,
    );
    assert.equal(confirmations, 1);
    assert.isTrue(
      (await hook({ toolName: "edit", input: { path: NodeURL.pathToFileURL(straight).href } }, ctx))
        ?.block,
    );
    assert.equal(confirmations, 2);
  });

  it("confirms NFD and curly-quote edit candidates that resolve outside the workspace", async () => {
    const cwd = NodePath.resolve("fixture-workspace");
    const composed = NodePath.join(cwd, "caf\u00e9.ts");
    const decomposed = NodePath.join(cwd, "cafe\u0301.ts");
    const straight = NodePath.join(cwd, "user's.ts");
    const curly = NodePath.join(cwd, "user\u2019s.ts");
    const outside = NodePath.resolve("fixture-outside", "file.ts");
    const missing = () => Object.assign(new Error("Fixture path missing"), { code: "ENOENT" });
    const tools = [{ name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } }];
    const safeExisting = new Set([cwd, composed, straight]);
    const unsafeExisting = new Set([decomposed, curly]);
    const handlers = await loadHooks([], [], {
      mode: "auto-accept-edits",
      cwd,
      tools,
      fs: {
        realpath: async (path: string) => {
          if (safeExisting.has(path)) return path;
          if (unsafeExisting.has(path)) return outside;
          throw missing();
        },
        lstat: async (path) => {
          if (safeExisting.has(path) || unsafeExisting.has(path)) return {};
          throw missing();
        },
        stat: async () => ({ isFile: () => true, nlink: 1, isDirectory: () => true }),
      },
    });
    const hook = handlers.get("tool_call") as (
      event: { toolName: string; input: unknown },
      ctx: { cwd: string; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: true } | undefined>;
    let confirmations = 0;
    const ctx = {
      cwd,
      ui: {
        confirm: async () => {
          confirmations++;
          return false;
        },
      },
    };
    assert.isTrue((await hook({ toolName: "edit", input: { path: "caf\u00e9.ts" } }, ctx))?.block);
    assert.equal(confirmations, 1);
    assert.isTrue((await hook({ toolName: "edit", input: { path: "user's.ts" } }, ctx))?.block);
    assert.equal(confirmations, 2);
  });

  it.each(["approval-required", "auto-accept-edits", "auto"])(
    "allows annotated T3 reads in %s while gating mutations and replacements",
    async (runtimeMode) => {
      const bridge = await loadMcpBridge({ modern: true, runtimeMode });
      const hook = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
      const confirmations: string[] = [];
      const ctx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      for (const prefix of ["mcp__cox__"]) {
        assert.isUndefined(
          await hook({ toolName: prefix + "orchestrator_capabilities", input: {} }, ctx),
        );
        assert.equal(
          (await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block,
          true,
        );
        assert.equal(
          (await hook({ toolName: prefix + "task_status", input: {} }, ctx))?.block,
          true,
        );
      }
      assert.equal(confirmations.length, 2);
      bridge.setBridgeSourcePath("/user/extensions/replacement.ts");
      assert.equal(
        (await hook({ toolName: "mcp__cox__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(
        (await hook({ toolName: "mcp__other__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(confirmations.length, 4);
    },
  );

  it("allows discovery without confirmation and still gates the discovered tool", async () => {
    type ToolCallHook = (
      event: { toolName: string; input: unknown },
      ctx: {
        signal: AbortSignal;
        ui: {
          confirm: (
            title: string,
            detail: string,
            options: { signal: AbortSignal },
          ) => Promise<boolean>;
        };
      },
    ) => Promise<{ block: true; reason: string } | undefined>;
    let toolCall: ToolCallHook | undefined;
    let searchPath = "builtin:tool-search";
    let searchSource = "builtin";
    await mcpExtensionScript.runInNewContext({
      process: { env: { T3_PI_RUNTIME_MODE: "approval-required" } },
      pi: {
        on: (name: string, handler: ToolCallHook) => {
          if (name === "tool_call") toolCall = handler;
        },
        getAllTools: () => [
          { name: "tool_search", sourceInfo: { source: searchSource, path: searchPath } },
        ],
      },
    });
    assert.isDefined(toolCall);
    const confirmations: string[] = [];
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      ui: {
        confirm: async (title: string, _detail: string, options: { signal: AbortSignal }) => {
          assert.strictEqual(options.signal, controller.signal);
          confirmations.push(title);
          return false;
        },
      },
    };
    assert.isUndefined(
      await toolCall!({ toolName: "tool_search", input: { query: "preview_snapshot" } }, ctx),
    );
    assert.equal(confirmations.length, 0);
    searchPath = "<builtin:tool-search>";
    assert.isUndefined(await toolCall!({ toolName: "tool_search", input: {} }, ctx));
    searchSource = "extension";
    assert.equal((await toolCall!({ toolName: "tool_search", input: {} }, ctx))?.block, true);
    searchSource = "builtin";
    const result = await toolCall!({ toolName: "mcp__cox__preview_snapshot", input: {} }, ctx);
    assert.equal(result?.block, true);
    assert.deepEqual(confirmations, ["Allow tool_search?", "Allow mcp__cox__preview_snapshot?"]);

    searchPath = "/extensions/custom-search.ts";
    const replaced = await toolCall!({ toolName: "tool_search", input: {} }, ctx);
    assert.equal(replaced?.block, true);
    assert.equal(confirmations.at(-1), "Allow tool_search?");
  });
});

async function loadRequestHook(serviceTier?: string): Promise<RequestHook> {
  const handlers = new Map<string, RequestHook>();
  const commands = new Map<string, { readonly handler: (args: string) => Promise<void> }>();
  await mcpExtensionScript.runInNewContext({
    process: { env: {} },
    pi: {
      on: (name: string, handler: RequestHook) => handlers.set(name, handler),
      registerCommand: (
        name: string,
        command: { readonly handler: (args: string) => Promise<void> },
      ) => commands.set(name, command),
    },
  });
  if (serviceTier !== undefined) await commands.get("t3-service-tier")!.handler(serviceTier);
  const hook = handlers.get("before_provider_request");
  assert.isDefined(hook);
  return hook!;
}

describe("Pi background compaction", () => {
  type Handler = (event: unknown, ctx: unknown) => unknown;
  const load = async (settings?: Record<string, unknown>) => {
    const handlers = new Map<string, Handler>();
    const commands = new Map<string, CommandHandler>();
    await mcpExtensionScript.runInNewContext({
      process: { env: {} },
      Buffer,
      pi: {
        on: (name: string, handler: Handler) => handlers.set(name, handler),
        registerCommand: (name: string, options: { handler: CommandHandler }) =>
          commands.set(name, options.handler),
        ...(settings === undefined ? {} : { getSettings: () => settings }),
      },
    });
    return { handlers, commands };
  };

  it("reports where Pi compacts for the current model", async () => {
    const big = { provider: "openai", id: "big", contextWindow: 500_000 };
    const reported = async (settings: Record<string, unknown> | undefined) => {
      const { handlers, commands } = await load(settings);
      const statuses: Array<[string, string | undefined]> = [];
      const ctx = {
        model: big,
        ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
      };
      // Silent until T3 asks, so a session with background compaction off sees nothing new.
      handlers.get("agent_start")!({}, ctx);
      assert.deepEqual(statuses, []);
      await (
        commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (args: string, ctx: unknown) => unknown
      )("", ctx);
      // A native /model or an extension switching models mid-session moves the point.
      handlers.get("model_select")!(
        { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
        { ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) } },
      );
      assert.isTrue(statuses.every(([key]) => key === PI_T3_COMPACTION_POINT_STATUS));
      return statuses.map(([, text]) => (text === undefined ? undefined : JSON.parse(text)));
    };
    assert.deepEqual(await reported({}), [
      { model: "openai/big", tokens: 500_000 - 16_384 },
      { model: "openai/small", tokens: 32_000 - 16_384 },
    ]);
    assert.deepEqual(await reported({ compaction: { reserveTokens: 8_000 } }), [
      { model: "openai/big", tokens: 492_000 },
      { model: "openai/small", tokens: 24_000 },
    ]);
    assert.deepEqual(
      await reported({
        compaction: {
          reserveTokens: 8_000,
          modelOverrides: { "openai/big": { reserveTokens: 400_000 } },
        },
      }),
      [
        { model: "openai/big", tokens: 100_000 },
        { model: "openai/small", tokens: 24_000 },
      ],
    );
    assert.deepEqual(await reported({ compaction: { enabled: false } }), [undefined, undefined]);
    // Pi before getSettings cannot say where it compacts.
    assert.deepEqual(await reported(undefined), [undefined, undefined]);

    // Turned off again when the setting is: the status is cleared and stays silent.
    const { handlers, commands } = await load({});
    const statuses: Array<[string, string | undefined]> = [];
    const ctx = {
      model: big,
      ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
    };
    const command = commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (
      args: string,
      ctx: unknown,
    ) => unknown;
    await command("", ctx);
    const text = "x".repeat(3000) + "last";
    const messagesToSummarize = [{ role: "toolResult", content: [{ type: "text", text }] }];
    const preparation = { messagesToSummarize, turnPrefixMessages: [] };
    handlers.get("session_before_compact")!({ preparation, reason: "threshold" }, ctx);
    assert.equal(preparation.messagesToSummarize[0]!.content[0]!.text, text);
    await command("off", ctx);
    handlers.get("agent_start")!({}, ctx);
    assert.deepEqual(statuses.at(-1), [PI_T3_COMPACTION_POINT_STATUS, undefined]);
    assert.equal(statuses.length, 2);
  });

  it("waits for a useful cut and shows both ends of long results to the summarizer", () => {
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_COMPACTION_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default function",
        "function",
      ),
    );
    const handlers = new Map<string, Handler>();
    NodeVM.runInNewContext(`${source}\nt3Compaction(pi)`, {
      pi: { on: (name: string, handler: Handler) => handlers.set(name, handler) },
      Pi: {
        estimateTokens: (message: { content: { text: string }[] }) =>
          message.content[0]!.text.length / 4,
      },
    });
    const hook = handlers.get("session_before_compact")!;
    const result = (text: string) => ({ role: "toolResult", content: [{ type: "text", text }] });
    const output = "start" + "x".repeat(1_500) + "required flag" + "y".repeat(11_000) + "done";
    const original = result(output);
    const preparation = {
      settings: { keepRecentTokens: 3000 },
      tokensBefore: 30_000,
      messagesToSummarize: [result("short")],
      turnPrefixMessages: [] as Array<typeof original>,
    };
    assert.deepEqual(hook({ preparation }, {}), { cancel: true });
    preparation.turnPrefixMessages.push(original);
    assert.isUndefined(hook({ preparation }, {}));
    const visible = preparation.turnPrefixMessages
      .map((message) => message.content[0]!.text.slice(0, 2000))
      .join("\n");
    assert.match(visible, /^start.*required flag.*done$/s);
    assert.isAtMost(visible.length, 2800);
    assert.equal(original.content[0]!.text, output);
    assert.deepEqual(preparation.messagesToSummarize, [result("short")]);
  });

  it("uses a prepared compaction only while its cut is still current", async () => {
    const { handlers, commands } = await load({});
    const prepared = {
      sessionFile: "/s/live.jsonl",
      model: "openai/big",
      leafId: "e3",
      summary: "Earlier work",
      firstKeptEntryId: "e2",
      tokensBefore: 100_000,
      estimatedTokensAfter: 20_000,
      usage: { input: 90_000, output: 2_000, cost: { total: 0.4 } },
      details: { readFiles: [] },
    };
    const hand = (value?: unknown) =>
      commands.get(PI_T3_PREPARED_COMPACTION_COMMAND)!(
        value === undefined ? "" : Buffer.from(JSON.stringify(value)).toString("base64"),
      );
    const entry = (id: string, type = "message") => ({ id, type });
    const branch = [entry("e1"), entry("e2"), entry("e3"), entry("e4")];
    const compact = (
      overrides: {
        branchEntries?: ReadonlyArray<ReturnType<typeof entry>>;
        customInstructions?: string;
        sessionFile?: string;
        tokensBefore?: number;
        settings?: { reserveTokens?: number; keepRecentTokens?: number };
        modelId?: string;
      } = {},
    ) =>
      handlers.get("session_before_compact")!(
        {
          preparation: {
            firstKeptEntryId: "e4",
            tokensBefore: overrides.tokensBefore ?? 150_000,
            settings: overrides.settings ?? { reserveTokens: 16_384 },
          },
          branchEntries: overrides.branchEntries ?? branch,
          customInstructions: overrides.customInstructions,
          reason: "threshold",
        },
        {
          model: { provider: "openai", id: overrides.modelId ?? "big", contextWindow: 200_000 },
          sessionManager: { getSessionFile: () => overrides.sessionFile ?? prepared.sessionFile },
        },
      );

    assert.isUndefined(compact());
    await hand(prepared);
    for (const stale of [
      { sessionFile: "/s/other.jsonl" },
      { branchEntries: [entry("e1"), entry("e2"), entry("e5")] },
      { branchEntries: [...branch, entry("c1", "compaction")] },
      {
        branchEntries: [
          ...branch,
          { ...entry("edit", "context_edit"), targetId: "e1", replacement: null },
        ],
      },
      { customInstructions: "Focus on tests" },
      { modelId: "small" },
      // 20k after the copy's compaction plus 170k since its cut does not fit under 183,616.
      { tokensBefore: 270_000 },
      { tokensBefore: 262_000, settings: { reserveTokens: 16_384, keepRecentTokens: 3000 } },
      // A size Pi could not compute never counts as fitting.
      { tokensBefore: Number.NaN },
      { settings: {} },
    ]) {
      assert.isUndefined(compact(stale), JSON.stringify(stale));
    }
    assert.deepEqual(compact(), {
      compaction: {
        summary: "Earlier work",
        firstKeptEntryId: "e2",
        tokensBefore: 150_000,
        // Pi records it on the compaction entry, so its session totals bill the copy's call.
        usage: prepared.usage,
        details: { readFiles: [] },
      },
    });
    handlers.get("session_compact")!({}, {});
    assert.isUndefined(compact());
    await hand(prepared);
    await hand();
    assert.isUndefined(compact());
    // A native /model drops it and tells the scheduler to allow a new preparation.
    let status: string | undefined;
    const ui = {
      setStatus: (_key: string, text?: string) => {
        status = text;
      },
    };
    await (commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (args: string, ctx: unknown) => unknown)(
      "",
      { ui },
    );
    await hand(prepared);
    handlers.get("model_select")!(
      { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
      { ui },
    );
    assert.isTrue(JSON.parse(status!).cleared);
    assert.isUndefined(compact());
    await hand(prepared);
    handlers.get("session_shutdown")!({ reason: "reload" }, { ui });
    assert.deepEqual(JSON.parse(status!), { tokens: 0, cleared: true });
    assert.isUndefined(compact());
  });
});

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens", "max_completion_tokens"])(
    "caps %s without changing the conversation or tools",
    async (key) => {
      const hook = await loadRequestHook();
      const payload = {
        model: "moonshotai/kimi-k2.6",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read" } }],
        [key]: 231_969,
      };
      const result = hook({ payload }, { model: { provider: "openrouter" } });
      assert.equal(result?.[key], 32_768);
      assert.strictEqual(result?.messages, payload.messages);
      assert.strictEqual(result?.tools, payload.tools);
      assert.equal(result?.model, payload.model);
      assert.equal(payload[key], 231_969);
    },
  );

  it("preserves smaller budgets and other providers' payloads", async () => {
    const hook = await loadRequestHook();
    for (const payload of [{ max_tokens: 8192 }, { max_completion_tokens: 32_768 }, {}, null]) {
      assert.isUndefined(hook({ payload }, { model: { provider: "openrouter" } }));
    }
    assert.isUndefined(
      hook({ payload: { max_tokens: 231_969 } }, { model: { provider: "anthropic" } }),
    );
  });
});

async function loadInputHook(commands: ReadonlyArray<SkillCommand>) {
  const handlers = await loadHooks(commands);
  const hook = handlers.get("input");
  assert.isDefined(hook);
  return Object.assign(hook as InputHook, {
    setInlineContext: handlers.get(`/${PI_T3_INLINE_CONTEXT_COMMAND}`) as CommandHandler,
  });
}

describe("Pi skill references", () => {
  it("loads every selected skill once while preserving inline prose, whitespace, and images", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const alpha = NodePath.join(directory, "alpha.md");
      const beta = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(alpha, "ALPHA_INSTRUCTIONS");
      await NodeFSP.writeFile(beta, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: alpha } },
        { name: "skill:beta", source: "skill", sourceInfo: { path: beta } },
      ]);
      const text =
        "Please use the $alpha philosophy，＄beta。 And $alpha.\n```ts\n  const x = 1;\n```";
      const images = [{ type: "image", data: "fixture" }];
      const result = await hook({ text, images }, { ui: { notify: assert.fail } });
      assert.equal(result?.action, "transform");
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.equal(result?.text.split("ALPHA_INSTRUCTIONS").length, 2);
      assert.equal(result?.text.split("BETA_INSTRUCTIONS").length, 2);
      assert.include(result?.text ?? "", `References are relative to ${directory}.`);
      assert.strictEqual(result?.images, images);
      const fullWidthOnly = await hook({ text: "＄beta" }, { ui: { notify: assert.fail } });
      assert.include(fullWidthOnly?.text ?? "", "BETA_INSTRUCTIONS");
      const bold = await hook({ text: "Use **$beta** now" }, { ui: { notify: assert.fail } });
      assert.include(bold?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("does not load a skill named only in handed-off history", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-handoff-"));
    try {
      const skills = ["deploy", "review"].map((name) => ({
        name: `skill:${name}`,
        source: "skill",
        sourceInfo: { path: NodePath.join(directory, `${name}.md`) },
      }));
      for (const { name, sourceInfo } of skills)
        await NodeFSP.writeFile(sourceInfo.path, `Instructions for ${name}`);
      const hook = await loadInputHook(skills);
      const ctx = { ui: { notify: assert.fail } };
      const history = "Earlier conversation:\nUser: $deploy the release\n\nUser message:\n";
      const text = history + "$review this";

      await hook.setInlineContext(`${history.length} ${text.length}`);
      const result = await hook({ text }, ctx);
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.include(result?.text, "Instructions for skill:review");
      assert.notInclude(result?.text, "Instructions for skill:deploy");

      // Another extension changed the announced prompt, so its boundary applies to no message.
      await hook.setInlineContext(`${history.length} ${text.length}`);
      const changed = await hook({ text: `${text}!` }, ctx);
      assert.include(changed?.text, "Instructions for skill:review");
      const later = await hook({ text: "$review ".padEnd(text.length, "a") }, ctx);
      assert.include(later?.text, "Instructions for skill:review");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("leaves unknown references and native skill commands for Pi", async () => {
    const hook = await loadInputHook([
      { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
    ]);
    for (const text of [
      "Explain $HOME",
      "/skill:alpha use $alpha",
      "Hello",
      "$missing",
      "Use ($alpha)",
      "Use the formula $alpha$ here.",
    ]) {
      assert.isUndefined(await hook({ text }, { ui: { notify: assert.fail } }));
    }
  });

  it("loads additional chips without duplicating a leading native skill", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(path, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
        { name: "skill:beta", source: "skill", sourceInfo: { path } },
      ]);
      const text = "/skill:alpha use $alpha and $beta";
      const result = await hook({ text }, { ui: { notify: assert.fail } });
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.notInclude(result?.text ?? "", '<skill name="alpha"');
      assert.include(result?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("reports an unreadable skill without deleting its reference or other selected instructions", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "readable.md");
      await NodeFSP.writeFile(path, "READABLE_INSTRUCTIONS");
      const hook = await loadInputHook([
        {
          name: "skill:missing",
          source: "skill",
          sourceInfo: { path: NodePath.join(directory, "missing.md") },
        },
        { name: "skill:readable", source: "skill", sourceInfo: { path } },
      ]);
      const notices: string[] = [];
      const text = "Use $missing and $readable";
      const result = await hook(
        { text },
        {
          ui: {
            notify: (message) => {
              notices.push(message);
            },
          },
        },
      );
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.include(result?.text ?? "", "READABLE_INSTRUCTIONS");
      assert.equal(notices.length, 1);
      assert.include(notices[0] ?? "", "Could not load skill missing");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });
});

it("sends speed on an Anthropic model with fast mode", async () => {
  const hook = await loadRequestHook("fast");
  const model = { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" };
  assert.deepEqual(hook({ payload: { model: model.id } }, { model }), {
    model: model.id,
    speed: "fast",
  });
});
