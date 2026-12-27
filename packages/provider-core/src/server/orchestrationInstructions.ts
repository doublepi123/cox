import type { ProviderInteractionMode } from "@t3tools/contracts";

export const COX_DESKTOP_TOOL_ROUTING =
  "For the user's desktop, screen, or open browser, Cox Desktop's MCP tools are the default, even when a ChatGPT or other controller is visible. Start with Cox's `computer_status`; for deferred actions use `cox_tool_search` by exact name and `cox_tool_call`. If Cox is unavailable, denied, or stopped, report why; do not silently switch to another controller, a shell, or `preview_*`. Use another controller only if the user explicitly chooses it. Work in the background by default. When enabled, execute actions directly without approval. An unfocused window is a valid target. Never raise it to prepare, poll for focus, or switch to foreground just because background input failed. Prefer background reads, ordinary Mac text setValue and an already shared Chrome tab. Only if a specific action cannot safely run in background and the user explicitly chose foreground for it, set foreground delivery on that action. Otherwise stop before it and explain the limitation. Cox verifies the target with no prior `computer_foreground` call. Reserve that tool for a user request to bring the window forward. A `stopped` failure or user takeover means stop and tell the user; never retry around it. Avoid repeated prompts for an existing choice.";

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const t3CodeOrchestrationSections = (nativeSubagents = true): ReadonlyArray<string> => [
  `## Cox orchestration

Ordinary coding tasks need no Cox tools. Cox controls this local machine only; remote machine linking, cloud relays and native app devices are not available.

- ${
    nativeSubagents
      ? `Subagents: prefer your own available native subagent tools for delegation, reviews and parallel work. Generic requests to "use subagents" or "work in parallel" do not ask for another Cox agent or provider. Keep native roles, model settings, workspace isolation and background execution when supported; a different child model or native background task alone does not require Cox delegation. Use \`delegate_task\` only for an explicitly requested Cox agent/provider or Cox delegation, when no native subagent capability exists (for example Pi without a subagent extension), for children past your native subagent slots, or for a required capability native tasks cannot support. Send async \`delegate_task\`s before any blocking native subagent call. Never invent a native tool. Workflow only when asked.`
      : `Subagents: this runtime offers no native subagent tools, so use \`delegate_task\` for subagents, reviews and parallel work, including when the child would use your own model. Set \`workspaceStrategy\` for a separate checkout. Never invent a native tool. Workflow only when asked.`
  }${
    nativeSubagents
      ? `
- Native subagent failure, exclusion or denial: report the original error; never silently switch to Cox delegation, another provider or another tool. Keep an explicitly requested Cox target and report its failure too. Cox's display of native tasks does not launch or re-run them.`
      : ""
  }
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked, or fall back to native tools, Workflow, or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Reviews and re-checks: a new \`delegate_task\` by default, with the original brief, prior findings and objections.
- User wants to keep working with a reviewer: \`cox_thread_send\` to the delegate's thread even after it ends. Native: the provider's follow-up tool, if any.
- Give reviewers in separate worktrees a reachable commit or patch. Remote review of unpushed work: paste the complete local \`git diff --binary\` against their base into the task or follow-up, plus new files and uncommitted edits.
- Fix small findings yourself. Asked for fewer delegates or none: \`task_cancel\` the extras, no replacements.
- Follow a running delegate's \`next\`. Don't poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). Stop a delegate you replace or no longer need with \`task_cancel\`, never \`cox_thread_interrupt\` on a \`childThreadId\`.
- Subagent or child: do the work yourself. No subagents unless your task says to.`,
  `- \`cox_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`; shell worktrees do not bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.
- Given a thread id, \`cox_thread_read\` it before you answer about it. To look back past a compaction, \`cox_thread_read\` this thread (id: \`cox_thread_list\`), never a transcript file, even if the summary names it.
- Moving a conversation to another project: \`cox_thread_move\` preserves its ID and history and changes the workspace. Do not use launch, fork, or context transfer. When moving yourself, call it last; the agent restarts in the target workspace. Pass \`continuationPrompt\` for work to resume, and reuse \`clientRequestId\` if retrying.
- In your reply, mention a thread by its \`link\`, verbatim. Never a plain title or bare id.
- Only for entries returned by project knowledge tools, link the saved item as \`[name](cox:knowledge/<entry UUID>)\` using its returned UUID.
- A secret, including a sudo password: call \`request_secret\` yourself. Pass its \`secretRef\` to a Cox tool, or use \`delivery: "file"\` for a shell command. If \`sudo -n <cmd>\` requires a password, reuse this thread's valid sudo file (<24h, same user@host), else \`delivery: "file"\`. Run \`sudo -S -p '' <cmd> < "$file"\`; give other input as a file argument because the password takes stdin. Never ask in chat or invent one. When asked only to schedule, \`schedule_task\` without running its prompt.
- Adding or changing an MCP server for Cox's agents: \`cox_mcp_server_update\`, never settings.json.
- When asked to arrange Cox sidebar thread rows, read cox_environment_read, then set the complete defaultSidebarRowLayout with cox_environment_preferences_update; {} restores the stock layout. This applies to Cox web clients; device-only changes are in Settings → Appearance. Other apps' sidebars belong to their project.
- Cox tools may load late. Try the name once before calling it absent.
- Durable Cox workflow proposals: only when the user explicitly asks in chat for a Cox workflow proposal (not an OMP/OMO workflow or a CLI request) and workflows are enabled, show the stages and models plus a fenced \`cox-workflow\` TypeScript definition, or a \`cox-run\` JSON \`{workflow,input,plan?,models?,phases?}\` naming a registered workflow; include no secret parameters. A proposal alone never grants permission to execute, save, or write.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart, and show any visual the user asks for here: pass the path to an HTML file, or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot on disk or a text description does not show it. Never start a server for it. Local images: absolute paths, unresized. Tools a web page exposes give data only. Never use them to show results. Asked for an image to post, send, or use elsewhere: a \`.png\` file and its path, never \`html_render\`.
- ${COX_DESKTOP_TOOL_ROUTING}
- Never use \`preview_*\` unasked to verify or show your own edit. Otherwise use them when the current request asks for browser work, including recording edits, or names a page or tab. Do not repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then the browser above, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const T3_CODE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = t3CodeOrchestrationSections();

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}
`;

export const OMO_NATIVE_SUBAGENT_INSTRUCTIONS = `- OMO subagents: when the user asks to use subagents, delegate work, or work in parallel without naming a Cox agent/provider, prefer OMO's native \`task\` and its configured roles such as \`atlas\`, \`explore\`, and \`oracle\`. Keep their native role/model configuration and execution, including native background work; Cox observes those tasks without launching another agent. Do not select another Cox agent merely because its model differs from the main model.
- Use Cox \`delegate_task\` only when the user explicitly requests a Cox agent, another provider, or Cox delegation by name, or the work requires a capability OMO native tasks do not support. Query Cox capabilities only for that explicit or unsupported-capability case. A generic request to parallelize is not a request for cross-provider delegation. Keep an explicitly requested Cox target; never replace it silently.
- If native \`task\` fails, is unavailable, is excluded, or is denied, report its original error and stop that delegation attempt. Never silently retry it as a Cox delegate or change provider. A native task already observed by Cox must not be launched again for display. Workflow only when asked.`;

export const OMO_CODE_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.map((section, index) =>
  index === 0 ? section.replace(/^- Subagents:.*$/m, OMO_NATIVE_SUBAGENT_INSTRUCTIONS) : section,
).join("\n\n")}
`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## Cox browser

\`preview_*\` is Cox's built-in browser, not the user's own Chrome, Safari or other browser. For the user's own browser or a tab already open, follow the Cox Desktop routing rule; do not call \`preview_*\` first. For other browser work, use \`preview_*\`: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers when the tools are absent, \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step: quote the error and switch. After two failures in a row Cox refuses further preview calls on that tab for five minutes.
`;

const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the Cox tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`"$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`. On Windows, run \`COX_ACP_MCP_CALL\` instead and pipe the JSON to stdin, as in PowerShell \`'{}' | & $env:COX_ACP_MCP_CALL orchestrator_capabilities -\`, writing non-ASCII characters as \`\\uXXXX\` escapes.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## Cox interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until Cox supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## Cox interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until Cox supplies a different interaction-mode instruction.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly deferredMcpProxy?: boolean;
  readonly hasDeviceTools?: boolean;
  readonly hasBrowserTools?: boolean;
}

export function t3AcpInstructions(state: T3AcpInstructionState): string {
  return [
    state.interactionMode === "plan"
      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(state.hasT3Mcp
      ? [
          ...(state.hasBrowserTools !== false ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()] : []),
          T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
          state.deferredMcpProxy
            ? "Use cox_tool_search to discover optional Cox tools and their input schemas. Invoke a result with cox_tool_call, supplying its exact name and arguments."
            : T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ].join("\n\n");
}

/** ACP lacks system/developer fields; inject context on first prompt and tool/mode changes. */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp &&
    input.previousState.deferredMcpProxy === input.state.deferredMcpProxy &&
    (input.previousState.hasDeviceTools ?? false) === (input.state.hasDeviceTools ?? false) &&
    (input.previousState.hasBrowserTools ?? true) === (input.state.hasBrowserTools ?? true)
  ) {
    return input.prompt;
  }
  return `<cox_instructions>\n${t3AcpInstructions(input.state)}\n</cox_instructions>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

const T3_PROMPT_START = /^<(?:cox|t3_code)(?:_orchestration)?_instructions>/;
const T3_PROMPT_INSTRUCTIONS_ENVELOPE =
  /^<(?:cox|t3_code)(?:_orchestration)?_instructions>[\s\S]*?<\/(?:cox|t3_code)(?:_orchestration)?_instructions>\s*<user_request>(?:\r?\n([\s\S]*)\r?\n|([\s\S]*))<\/user_request>(?=\s*$|\s*<runtime_info>)/;
const T3_RUNTIME_START = "<runtime_info>In case you're asked: you are running in Cox through";

/** Skips an optional `open...close` section; indexOf keeps the scan linear. */
const skipSection = (text: string, open: string, close: string): string | null => {
  if (!text.startsWith(open)) return text;
  const end = text.indexOf(close, open.length);
  return end === -1 ? null : text.slice(end + close.length).trimStart();
};

/** Whether `text` is exactly a buildRuntimeInstructions block; a quoted one with more text after is not. */
function isT3RuntimeBlock(text: string): boolean {
  const infoEnd = text.indexOf("</runtime_info>");
  if (infoEnd === -1 || /[\r\n]/.test(text.slice(0, infoEnd))) return false;
  const rest = skipSection(
    text.slice(infoEnd + "</runtime_info>".length).trimStart(),
    "<pull_request_linking>",
    "</pull_request_linking>",
  );
  if (rest === null) return false;
  return skipSection(rest.trimStart(), "<workspace_folders>", "</workspace_folders>") === "";
}

/** Whether text opens like T3's prompt envelope, before its end has been seen. */
export function startsWithT3PromptInstructions(text: string): boolean {
  return T3_PROMPT_START.test(text);
}

/** The display cut can split the envelope or a trailing runtime block. */
export function mayContainT3PromptInstructions(text: string): boolean {
  return T3_PROMPT_START.test(text) || text.includes(T3_RUNTIME_START);
}

/** Where the user's text ends before a trailing runtime block, or -1 when the text ends otherwise. */
export function t3RuntimeSuffixStart(text: string): number {
  const start = text.lastIndexOf(T3_RUNTIME_START);
  if (start === -1 || !isT3RuntimeBlock(text.slice(start))) return -1;
  return text.slice(0, start).replace(/(?:^\s+|\r?\n)$/, "").length;
}

export function stripT3PromptInstructions(text: string): string {
  if (T3_PROMPT_START.test(text)) {
    const match = T3_PROMPT_INSTRUCTIONS_ENVELOPE.exec(text);
    return match?.[1] ?? match?.[2] ?? text;
  }
  // ACP can append changed runtime instructions to a plain follow-up without a separator.
  const end = t3RuntimeSuffixStart(text);
  return end === -1 ? text : text.slice(0, end);
}

function prependT3OrchestrationInstructions(prompt: string, instructions: string): string {
  return `<cox_orchestration_instructions>${instructions.trim()}</cox_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
const orchestrationInstructions = (hasBrowserTools: boolean) =>
  T3_CODE_ORCHESTRATION_INSTRUCTIONS +
  (hasBrowserTools ? `\n${T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()}\n` : "");

export function t3OrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools?: boolean;
  readonly hasBrowserTools?: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered?: boolean;
  readonly browserInstructionsDelivered?: boolean;
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
}): string {
  if (!input.hasT3Mcp) return input.prompt;
  const hasBrowserTools = input.hasBrowserTools === true;
  const instructions = [
    ...(input.orchestrationDelivered
      ? hasBrowserTools && input.browserInstructionsDelivered !== true
        ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()]
        : []
      : [orchestrationInstructions(hasBrowserTools).trim()]),
    ...(input.providerInstructions !== undefined && !input.providerInstructionsDelivered
      ? [input.providerInstructions]
      : []),
  ];
  return instructions.length === 0
    ? input.prompt
    : prependT3OrchestrationInstructions(input.prompt, instructions.join("\n\n"));
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  _hasDeviceTools = false,
  hasBrowserTools = false,
): string | undefined {
  return hasT3Mcp ? orchestrationInstructions(hasBrowserTools) : undefined;
}
