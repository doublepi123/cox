import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([undefined, { browser: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});

describe("Codex runtime context", () => {
  it("describes Markdown media support in the runtime context in both modes", () => {
    {
      const instructions = runtimeInstructions({
        model: "gpt-5.3-codex",
        reasoningEffort: "high",
      });
      NodeAssert.match(
        instructions,
        /<runtime_info>.*embed images, video, and audio.*Markdown image syntax with absolute file paths.*Link every other file you cite or produce by its absolute path.*files viewer.*<\/runtime_info>/,
      );
    }
  });

  it("flattens multiline metadata into single-line runtime info", () => {
    const instructions = runtimeInstructions({
      model: "gpt\n5.3\ncodex",
      reasoningEffort: " high\neffort ",
    });

    NodeAssert.match(instructions, /as gpt 5\.3 codex with high effort reasoning effort/);
    NodeAssert.doesNotMatch(instructions, /<runtime_info>[^<]*\n/);
  });
});

describe("Codex orchestration context", () => {
  it.each([true, false])("prefers Cox Desktop when the preview browser is %s", (browser) => {
    const context = buildCodexAdditionalContext({ model: "gpt-6.1-sol" }, { browser });
    const instructions = Object.values(context)
      .map(({ value }) => value)
      .join("\n");
    NodeAssert.match(instructions, /Cox Desktop's MCP tools are the default, even when a ChatGPT/);
    NodeAssert.match(instructions, /Start with Cox's `computer_status`/);
    NodeAssert.match(instructions, /Use another controller only if the user explicitly chooses it/);
    NodeAssert.doesNotMatch(instructions, /or your own/);
  });

  it("routes subagents native first, delegate_task for the rest", () => {
    const orchestration = Object.entries(buildCodexAdditionalContext({ model: "gpt-6.1-sol" }))
      .filter(([key]) => key.startsWith("cox_orchestration_"))
      .map(([, entry]) => entry.value)
      .join("\n");

    NodeAssert.ok(orchestration.includes("prefer your own available native subagent tools"));
    NodeAssert.ok(
      orchestration.includes(
        "a different child model or native background task alone does not require Cox delegation",
      ),
    );
    NodeAssert.ok(orchestration.includes("when no native subagent capability exists"));
    NodeAssert.ok(orchestration.includes("never silently switch to Cox delegation"));
    NodeAssert.ok(
      orchestration.includes(
        "Reviews and re-checks: a new `delegate_task` by default, with the original brief, prior findings and objections.",
      ),
    );
    NodeAssert.ok(
      orchestration.includes(
        "User wants to keep working with a reviewer: `cox_thread_send` to the delegate's thread even after it ends. Native: the provider's follow-up tool, if any.",
      ),
    );
    NodeAssert.ok(
      orchestration.includes(
        "Give reviewers in separate worktrees a reachable commit or patch. Remote review of unpushed work: paste the complete local `git diff --binary` against their base into the task or follow-up, plus new files and uncommitted edits.",
      ),
    );
    NodeAssert.ok(
      orchestration.includes(
        "Fix small findings yourself. Asked for fewer delegates or none: `task_cancel` the extras, no replacements.",
      ),
    );
    NodeAssert.ok(!orchestration.includes("never a `cox_thread_send`"));
    NodeAssert.ok(!orchestration.includes("inheritedOptions"));
    NodeAssert.ok(!orchestration.includes("Prefer native"));
    // The ACP terminal fallback is ACP-only; Codex agents never need it.
    NodeAssert.ok(!orchestration.includes("acp-mcp-call"));
  });
});

function runtimeInstructions(runtime: Parameters<typeof buildCodexAdditionalContext>[0]) {
  return buildCodexAdditionalContext(runtime).cox_runtime!.value;
}
