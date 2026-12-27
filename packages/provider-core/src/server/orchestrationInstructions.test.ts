import { assert, describe, it } from "@effect/vitest";
import {
  COX_DESKTOP_TOOL_ROUTING,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_SECTIONS,
  OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
  stripT3PromptInstructions,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationSections,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("local agent instructions", () => {
  it("routes desktop actions to Cox even when a competing MCP is visible", () => {
    for (const instructions of [
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
      t3AcpPromptWithInstructions({
        prompt: "Inspect my open browser window.",
        state: { interactionMode: "default", hasT3Mcp: true, deferredMcpProxy: true },
      }),
    ]) {
      assert.include(instructions, COX_DESKTOP_TOOL_ROUTING);
      assert.notInclude(instructions, "or your own");
    }
    assert.include(COX_DESKTOP_TOOL_ROUTING, "Cox Desktop's MCP tools are the default");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "do not silently switch");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "Work in the background by default");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "An unfocused window is a valid target");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "the user explicitly chose foreground");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "stop before it");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "execute actions directly without approval");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "no prior `computer_foreground` call");
    assert.include(COX_DESKTOP_TOOL_ROUTING, "A `stopped` failure or user takeover means stop");
    assert.notInclude(COX_DESKTOP_TOOL_ROUTING, "native Cox prompt");
  });

  it("routes runtimes without native subagents through Cox delegation", () => {
    const [first, ...rest] = t3CodeOrchestrationSections(false);
    assert.include(first, "this runtime offers no native subagent tools");
    assert.include(first, "use `delegate_task` for subagents");
    assert.include(first, "`workspaceStrategy` for a separate checkout");
    assert.notInclude(first, "prefer your own available native subagent tools");
    assert.notInclude(first, "Native subagent failure");
    assert.deepStrictEqual(rest, T3_CODE_ORCHESTRATION_SECTIONS.slice(1));
    for (const section of t3CodeOrchestrationSections(false))
      assert.isBelow(Buffer.byteLength(section), 4000);
    assert.deepStrictEqual(t3CodeOrchestrationSections(), T3_CODE_ORCHESTRATION_SECTIONS);
  });

  it("prefers each provider's native subagents without turning background work or a different child model into cross-provider delegation", () => {
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "prefer your own available native subagent tools",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "Pi without a subagent extension");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "a different child model or native background task alone does not require Cox delegation",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "never silently switch to Cox delegation");
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "it finishes in this turn");
    for (const section of T3_CODE_ORCHESTRATION_SECTIONS)
      assert.isBelow(Buffer.byteLength(section), 4000);
    const prompt = t3AcpPromptWithInstructions({
      prompt: "Use subagents in parallel",
      state: { interactionMode: "default", hasT3Mcp: true },
    });
    assert.include(prompt, "prefer your own available native subagent tools");
  });

  it("guides native and non-native agents to propose Cox workflows only when asked", () => {
    for (const section of [
      t3CodeOrchestrationSections(true)[1]!,
      t3CodeOrchestrationSections(false)[1]!,
    ]) {
      assert.include(section, "explicitly asks in chat for a Cox workflow proposal");
      assert.include(section, "not an OMP/OMO workflow or a CLI request");
      assert.include(section, "show the stages and models");
      assert.include(section, "`cox-workflow` TypeScript definition");
      assert.include(section, "`cox-run` JSON `{workflow,input,plan?,models?,phases?}`");
      assert.include(section, "registered workflow");
      assert.include(section, "no secret parameters");
      assert.include(section, "proposal alone never grants permission to execute, save, or write");
      assert.isBelow(Buffer.byteLength(section), 4000);
    }
  });

  it("gives OMO its configured native task roles and never a hidden Cox fallback", () => {
    assert.include(OMO_CODE_ORCHESTRATION_INSTRUCTIONS, "OMO's native `task`");
    for (const role of ["atlas", "explore", "oracle"])
      assert.include(OMO_CODE_ORCHESTRATION_INSTRUCTIONS, role);
    assert.include(OMO_CODE_ORCHESTRATION_INSTRUCTIONS, "including native background work");
    assert.include(OMO_CODE_ORCHESTRATION_INSTRUCTIONS, "report its original error");
    assert.include(
      OMO_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Never silently retry it as a Cox delegate",
    );
  });
  it("advertises only the available local tool surface", () => {
    assert.equal(t3OrchestrationSystemPrompt(true), T3_CODE_ORCHESTRATION_INSTRUCTIONS);
    assert.isUndefined(t3OrchestrationSystemPrompt(false));
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "cox_environment_link");
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "device_open");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "cox_thread_move");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "preserves its ID and history");
    const first = t3OrchestrationPrompt({
      prompt: "Inspect this project.",
      hasT3Mcp: true,
      orchestrationDelivered: false,
    });
    assert.include(first, "Inspect this project.");
    assert.include(first, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(
      t3OrchestrationPrompt({ prompt: "Continue.", hasT3Mcp: true, orchestrationDelivered: true }),
      "Continue.",
    );
    assert.equal(
      t3OrchestrationPrompt({
        prompt: "Continue.",
        hasT3Mcp: false,
        orchestrationDelivered: false,
      }),
      "Continue.",
    );
  });

  it("delivers provider instructions to a conversation that already knows Cox", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Continue.",
        hasT3Mcp: true,
        orchestrationDelivered: true,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Continue.");
  });

  it("refreshes ACP context when local tool availability or interaction mode changes", () => {
    const state = { interactionMode: "default", hasT3Mcp: true } as const;
    const first = t3AcpPromptWithInstructions({ prompt: "Inspect the project.", state });
    assert.include(first, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.notInclude(first, "ELECTRON_RUN_AS_NODE");
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    const plan = t3AcpPromptWithInstructions({
      prompt: "Plan the change.",
      state: { ...state, interactionMode: "plan" },
      previousState: state,
    });
    assert.include(plan, "interaction mode: Plan");
    const noTools = t3AcpPromptWithInstructions({
      prompt: "Inspect locally.",
      state: { ...state, hasT3Mcp: false },
      previousState: state,
    });
    assert.notInclude(noTools, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.include(
      t3AcpPromptWithInstructions({ prompt: "/compact", state }),
      "<user_request>\n/compact\n</user_request>",
    );
  });

  it("includes browser tool guidance when preview capabilities are enabled", () => {
    const system = t3OrchestrationSystemPrompt(true, false, true);
    assert.include(system ?? "", T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim());
    const withoutBrowser = t3OrchestrationSystemPrompt(true, false, false);
    assert.notInclude(withoutBrowser ?? "", T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim());
    const prompt = t3OrchestrationPrompt({
      prompt: "Open the preview.",
      hasT3Mcp: true,
      hasBrowserTools: true,
      orchestrationDelivered: true,
      browserInstructionsDelivered: false,
    });
    assert.include(prompt, T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim());
    const alreadyDelivered = t3OrchestrationPrompt({
      prompt: "Continue.",
      hasT3Mcp: true,
      hasBrowserTools: true,
      orchestrationDelivered: true,
      browserInstructionsDelivered: true,
    });
    assert.equal(alreadyDelivered, "Continue.");
  });

  it("strips echoed Cox prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripT3PromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripT3PromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripT3PromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <cox_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });
});
