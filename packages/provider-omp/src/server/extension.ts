import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { buildPiRpcLaunch, materializePiT3McpExtension } from "@t3tools/provider-pi/server";
import { T3_CODE_ORCHESTRATION_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  OMP_CONTROL_CHALLENGE_ENV,
  OMP_CONTROL_INPUT_PREFIX,
  OMP_CONTROL_RESULT_PREFIX,
} from "./extensionControl.ts";
import { OMP_OUTPUT_EXTENSION } from "./rpcOutput.ts";

export const OMP_T3_MCP_EXTENSION_FILENAME = "cox-omp-extension.ts";
export const OMP_APPROVAL_MODE_ENV = "COX_OMP_APPROVAL_MODE";

export type OmpApprovalMode = "always-ask" | "write" | "yolo";

const OMP_RUNTIME_MODES: ReadonlyArray<
  "approval-required" | "auto-accept-edits" | "auto" | "full-access"
> = ["approval-required", "auto-accept-edits", "auto", "full-access"];

export function ompApprovalMode(
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access",
): OmpApprovalMode {
  switch (runtimeMode) {
    case "approval-required":
    case "auto":
      return "always-ask";
    case "auto-accept-edits":
      return "write";
    case "full-access":
      return "yolo";
  }
}

const OMP_BRIDGE_INSTRUCTIONS =
  "Cox tools use their full mcp__cox__<name> names, such as mcp__cox__orchestrator_capabilities, mcp__cox__delegate_task and mcp__cox__task_status; when available, call direct top-level tools directly and prefer direct mcp__cox__html_render with its structured arguments over bash, mcp-cox, xd:// or a script, and the shell command forms listed below apply only to optional Cox tools. omp may bind an over-threshold Cox MCP server into its eval namespace while eval is active, hiding essential Cox tools from the top-level tool list; if direct mcp__cox__html_render is unavailable, call it from one standalone JS eval cell using print(await cox.html_render({...})) that prints only the render result and has no other output, and do not try to reach html_render through mcp-cox. mcp__cox__delegate_task takes the work in task, not prompt. Prefer omp's native task tool for generic subagent or parallel work; use Cox delegation only when Cox orchestration is explicitly requested or the native tool cannot provide the capability. Optional Cox tools may not be top-level tools; mcp-cox lists only optional Cox tools. Follow the command form the system prompt lists: when it lists individual mcp__cox__<name> commands, run mcp__cox__<name> --help in bash before first use, then run mcp__cox__<name> with those arguments; when it lists mcp-cox instead (omp's configurable MCP namespace threshold defaults to more than 12 discoverable Cox tools), run mcp-cox --help, then run mcp-cox <group> <command> or mcp-cox <command> with the arguments its help shows; without bash they are ordinary tools. When it lists xd:// devices instead, read xd://mcp__cox__<name> for the parameter schema and execute with write at that path using content containing the JSON arguments object. Never invent native task tools or switch between native and Cox delegation silently after an error, exclusion or denial.";

export const OMP_EXTENSION_SOURCE = `\
import coxBridge from "./pi-t3-mcp-extension.ts";

const APPROVAL_ENV = ${JSON.stringify(OMP_APPROVAL_MODE_ENV)};
const MCP_PREFIX = "mcp__cox__";
const READ_TOOLS = new Set(["orchestrator_capabilities", "task_status"]);
const DIRECT_TOOLS = new Set([...READ_TOOLS, "delegate_task", "html_render"]);
const CONTROL_ENV = ${JSON.stringify(OMP_CONTROL_CHALLENGE_ENV)};
const CONTROL_INPUT_PREFIX = ${JSON.stringify(OMP_CONTROL_INPUT_PREFIX)};
const CONTROL_RESULT_PREFIX = ${JSON.stringify(OMP_CONTROL_RESULT_PREFIX)};
const CONTROL_TEXT_LIMIT = 32000;

${OMP_OUTPUT_EXTENSION}

const controlFailure = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const controlMemory = (status) => {
  const value = status !== null && typeof status === "object" ? status : {};
  const base = {
    backend: typeof value.backend === "string" ? value.backend : "off",
    active: value.active === true,
    writable: value.writable === true,
    searchable: value.searchable === true,
  };
  if (typeof value.scope === "string") base.scope = value.scope;
  if (typeof value.message === "string") base.message = value.message;
  return base;
};

const controlAssistantText = (message) => {
  const content = message && typeof message === "object" ? message.content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!block || typeof block !== "object" || block.type !== "text" || typeof block.text !== "string") return [];
      return [block.text];
    })
    .join("");
};

const controlMemoryStatus = async (ctx) => {
  const memory = ctx.memory;
  if (!memory || typeof memory.status !== "function") {
    return {
      backend: "off",
      active: false,
      writable: false,
      searchable: false,
      message: "Memory is unavailable in this Oh My Pi session.",
    };
  }
  return controlMemory(await memory.status());
};

const controlRunMemory = async (ctx, action) => {
  const memory = ctx.memory;
  const base = await controlMemoryStatus(ctx);
  if (action.type === "memoryStatus") return base;
  if (action.type === "memorySearch") {
    if (typeof action.query !== "string" || action.query.trim().length === 0 || action.query.length > CONTROL_TEXT_LIMIT)
      throw controlFailure("invalid_request", "The memory search query must be non-empty text.");
    if (base.active !== true)
      throw controlFailure("memory_unavailable", base.message || "Memory is not active.");
    if (base.searchable !== true)
      throw controlFailure("memory_unavailable", "Memory search is not available in this Oh My Pi session.");
    if (!memory || typeof memory.search !== "function")
      throw controlFailure("memory_unavailable", "Memory search is not available.");
    const result = await memory.search(action.query);
    const value = result !== null && typeof result === "object" ? result : {};
    const items = Array.isArray(value.items)
      ? value.items.flatMap((item) => {
          if (!item || typeof item !== "object" || typeof item.content !== "string") return [];
          const row = { content: item.content };
          if (typeof item.source === "string") row.source = item.source;
          return [row];
        })
      : [];
    const next = { ...base, items };
    if (typeof value.backend === "string" && value.backend.length > 0) next.backend = value.backend;
    if (typeof value.message === "string") next.message = value.message;
    return next;
  }
  if (action.type === "memorySave") {
    if (typeof action.content !== "string" || action.content.trim().length === 0 || action.content.length > CONTROL_TEXT_LIMIT)
      throw controlFailure("invalid_request", "The memory content must be non-empty text.");
    if (base.active !== true)
      throw controlFailure("memory_unavailable", base.message || "Memory is not active.");
    if (base.writable !== true)
      throw controlFailure("memory_unavailable", "Memory is not writable in this Oh My Pi session.");
    if (!memory || typeof memory.save !== "function")
      throw controlFailure("memory_unavailable", "Memory is not writable in this Oh My Pi session.");
    const result = await memory.save(action.content);
    const value = result !== null && typeof result === "object" ? result : {};
    const next = { ...base };
    if (typeof value.backend === "string" && value.backend.length > 0) next.backend = value.backend;
    if (typeof value.stored === "number" && Number.isInteger(value.stored) && value.stored >= 0) next.stored = value.stored;
    if (typeof value.queued === "boolean") next.queued = value.queued;
    if (typeof value.message === "string") next.message = value.message;
    return next;
  }
  throw controlFailure("invalid_request", "Invalid Oh My Pi memory control request.");
};

const controlRunEdit = async (ctx, action) => {
  const manager = ctx.sessionManager;
  if (!manager || typeof manager.getLeafId !== "function" || typeof manager.getEntry !== "function" || typeof manager.getBranch !== "function" || typeof manager.appendMessageToBranch !== "function")
    throw controlFailure("unsupported", "This Oh My Pi session cannot append a branch reply.");
  const entryId = action.entryId;
  const expectedLeafId = action.expectedLeafId;
  const text = action.text;
  if (typeof entryId !== "string" || entryId.length === 0 || typeof expectedLeafId !== "string" || expectedLeafId.length === 0)
    throw controlFailure("invalid_request", "Invalid Oh My Pi assistant edit.");
  if (typeof text !== "string" || text.trim().length === 0 || text.length > CONTROL_TEXT_LIMIT)
    throw controlFailure("invalid_request", "The edited reply must be non-empty text.");
  if (manager.getLeafId() !== expectedLeafId)
    throw controlFailure("stale_leaf", "The Oh My Pi conversation has moved since it was opened.");
  const entry = manager.getEntry(entryId);
  if (!entry || entry.type !== "message" || !entry.message || entry.message.role !== "assistant")
    throw controlFailure("not_assistant", "The entry is not an assistant reply on the active Oh My Pi branch.");
  const branch = manager.getBranch();
  if (!Array.isArray(branch) || !branch.some((item) => item && item.id === entryId))
    throw controlFailure("not_assistant", "The entry is not an assistant reply on the active Oh My Pi branch.");
  const original = entry.message;
  if (controlAssistantText(original) === text) return { leafId: expectedLeafId };
  const message = {
    role: "assistant",
    content: [{ type: "text", text }],
    api: original.api,
    provider: original.provider,
    model: original.model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  const appended = manager.appendMessageToBranch(message, entry.parentId, { preserveActiveLeaf: true });
  if (typeof appended !== "string" || appended.length === 0)
    throw controlFailure("invalid_response", "Oh My Pi did not append the edited reply.");
  if (manager.getLeafId() !== expectedLeafId)
    throw controlFailure("invalid_response", "Oh My Pi moved the active branch during the edit.");
  return { leafId: appended };
};

const controlAction = async (ctx, action, nativeThreadId) => {
  if (!action || typeof action !== "object" || Array.isArray(action))
    throw controlFailure("invalid_request", "Invalid Oh My Pi control request.");
  const manager = ctx.sessionManager;
  const currentThread = manager && typeof manager.getSessionFile === "function" ? manager.getSessionFile() : undefined;
  if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0 || currentThread !== nativeThreadId)
    throw controlFailure("stale_session", "The Oh My Pi session changed since this control was opened.");
  if (action.type === "memoryStatus" || action.type === "memorySearch" || action.type === "memorySave")
    return controlRunMemory(ctx, action);
  if (action.type === "edit") return controlRunEdit(ctx, action);
  throw controlFailure("unsupported", "This Oh My Pi control action is not available.");
};

const startControl = (ctx, challenge) => {
  const inputTitle = CONTROL_INPUT_PREFIX + challenge;
  const resultPrefix = CONTROL_RESULT_PREFIX + challenge + ":";
  const ui = ctx.ui;
  const run = async () => {
    while (true) {
      let raw;
      try {
        raw = await ui.input(inputTitle);
      } catch {
        return;
      }
      if (typeof raw !== "string") return;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 1 || typeof parsed.id !== "string")
        continue;
      let envelope;
      try {
        const result = await controlAction(ctx, parsed.action, parsed.nativeThreadId);
        envelope = JSON.stringify({ v: 1, id: parsed.id, ok: true, result });
      } catch (error) {
        const code = error && typeof error === "object" && typeof error.code === "string" ? error.code : "failed";
        const message = error instanceof Error ? error.message : String(error);
        envelope = JSON.stringify({ v: 1, id: parsed.id, ok: false, error: { code, message } });
      }
      try {
        ui.notify(resultPrefix + envelope, "info");
      } catch {
        return;
      }
    }
  };
  void run().catch(() => {});
};

export default async function coxOmpExtension(omp) {
  const controlChallenge = process.env[CONTROL_ENV];
  delete process.env[CONTROL_ENV];
  const pendingToolUpdates = new Set();
  const trackToolUpdate = (promise) => {
    pendingToolUpdates.add(promise);
    void promise.then(() => pendingToolUpdates.delete(promise), () => pendingToolUpdates.delete(promise));
  };
  const settleToolUpdates = async () => {
    while (pendingToolUpdates.size > 0) await Promise.all([...pendingToolUpdates]);
  };
  const adapted = new Proxy(omp, {
    get(target, key, receiver) {
      if (key === "getPermissionPreset") {
        return () => process.env[APPROVAL_ENV] ?? "yolo";
      }
      if (key === "getCommands") {
        return () => target.getCommands().map((command) => ({ ...command, sourceInfo: { path: command.path } }));
      }
      if (key === "setActiveTools") {
        return (toolNames) => {
          trackToolUpdate(Promise.resolve(target.setActiveTools(toolNames)));
        };
      }
      if (key === "registerTool") {
        const register = target.registerTool.bind(target);
        return (tool) => {
          const base = typeof tool.name === "string" && tool.name.startsWith(MCP_PREFIX)
            ? tool.name.slice(MCP_PREFIX.length)
            : undefined;
          register(base === undefined ? tool : {
            ...tool,
            approval: READ_TOOLS.has(base) ? "read" : "exec",
            loadMode: DIRECT_TOOLS.has(base) ? "essential" : "discoverable",
            mcpServerName: "cox",
            mcpToolName: base,
          });
        };
      }
      if (key === "on") {
        return (event, handler, options) => {
          target.on(event, async (ompEvent, ctx) => {
            const piEvent = event === "before_agent_start" && ompEvent !== null && typeof ompEvent === "object" && Array.isArray(ompEvent.systemPrompt)
              ? { ...ompEvent, systemPrompt: ompEvent.systemPrompt.join("\\n\\n") }
              : ompEvent;
            const result = await handler(piEvent, ctx);
            await settleToolUpdates();
            return result;
          }, options);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const bridge = await coxBridge(adapted, {
    appendSystemPrompt: true,
    orchestrationInstructions: ${JSON.stringify(T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim())},
    bridgeInstructions: ${JSON.stringify(OMP_BRIDGE_INSTRUCTIONS)},
  });
  await settleToolUpdates();
  if (typeof controlChallenge === "string" && controlChallenge.length > 0 && typeof omp.on === "function") {
    let controlStarted = false;
    const startOutput = registerOutput(omp, controlChallenge);
    adapted.on("session_start", (_event, ctx) => {
      if (controlStarted || !ctx || ctx.mode !== "rpc") return;
      if (!ctx.agent || ctx.agent.kind !== "main") return;
      if (!ctx.ui || typeof ctx.ui.input !== "function" || typeof ctx.ui.notify !== "function") return;
      controlStarted = true;
      startOutput(ctx.ui);
      startControl(ctx, controlChallenge);
    });
  }
  return bridge;
}
`;

export const materializeOmpExtension: typeof materializePiT3McpExtension = Effect.fn(
  "materializeOmpExtension",
)(function* (cacheDir: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* materializePiT3McpExtension(cacheDir);
  const dest = `${cacheDir.replace(/\\/g, "/")}/${OMP_T3_MCP_EXTENSION_FILENAME}`;
  const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
  if (existing !== OMP_EXTENSION_SOURCE) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
        const temporary = `${directory.replace(/\\/g, "/")}/${OMP_T3_MCP_EXTENSION_FILENAME}`;
        yield* fs.writeFileString(temporary, OMP_EXTENSION_SOURCE, { mode: 0o600 });
        yield* fs.rename(temporary, dest).pipe(Effect.retry({ times: 3 }));
      }),
    );
  }
  return dest;
});

const CONTROLLED_OMP_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--auto-approve",
  "--yolo",
]);

const CONTROLLED_OMP_ARGUMENTS_WITH_VALUES = new Set(["--approval-mode", "--permission-preset"]);

function withoutControlledOmpArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (CONTROLLED_OMP_ARGUMENTS_WITHOUT_VALUES.has(arg)) continue;
    const controlled = [...CONTROLLED_OMP_ARGUMENTS_WITH_VALUES].find(
      (flag) => arg === flag || arg.startsWith(`${flag}=`),
    );
    if (controlled !== undefined) {
      if (arg === controlled) index += 1;
      continue;
    }
    filtered.push(arg.startsWith("-e=") ? `--extension=${arg.slice(3)}` : arg);
  }
  return filtered;
}

function hasExplicitExtension(args: ReadonlyArray<string>, extensionPath: string): boolean {
  const wanted = extensionPath.replace(/\\/g, "/").replace(/\/+$/, "");
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const flag = ["--extension", "-e"].find((flag) => arg === flag || arg?.startsWith(`${flag}=`));
    if (flag === undefined || arg === undefined) continue;
    const configured = arg === flag ? args[++index] : arg.slice(flag.length + 1);
    if (configured !== undefined && configured.replace(/\\/g, "/").replace(/\/+$/, "") === wanted)
      return true;
  }
  return false;
}

const EXTENSION_LOADING_ARGUMENTS = new Set(["--extension", "-e", "--hook", "--trusted-extension"]);

function withoutExplicitExtensions(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (EXTENSION_LOADING_ARGUMENTS.has(arg)) {
      index += 1;
      continue;
    }
    if ([...EXTENSION_LOADING_ARGUMENTS].some((flag) => arg.startsWith(`${flag}=`))) continue;
    filtered.push(arg);
  }
  return filtered;
}

function withoutToolSelectionArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--tools" || arg === "--exclude-tools" || arg === "-xt") {
      index += 1;
      continue;
    }
    if (
      arg === "--no-tools" ||
      arg === "--no-builtin-tools" ||
      arg.startsWith("--tools=") ||
      arg.startsWith("--exclude-tools=")
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function isOmpRuntimeMode(
  value: string | undefined,
): value is "approval-required" | "auto-accept-edits" | "auto" | "full-access" {
  return value !== undefined && (OMP_RUNTIME_MODES as readonly string[]).includes(value);
}

export type OmpLaunchInput = Parameters<typeof buildPiRpcLaunch>[0] & {
  readonly configOverlayPath?: string;
};

export const buildOmpLaunch = (input: OmpLaunchInput): ReturnType<typeof buildPiRpcLaunch> => {
  const hasT3Extension = input.disableExtensions !== true && input.extensionPath !== undefined;
  const controlled = withoutControlledOmpArguments(
    input.disableExtensions === true
      ? withoutExplicitExtensions(input.launchArgs)
      : input.launchArgs,
  );
  const launchArgs =
    input.disableTools === true ? withoutToolSelectionArgs(controlled) : controlled;
  const runtimeMode = isOmpRuntimeMode(input.runtimeMode) ? input.runtimeMode : undefined;
  const args = [
    "--mode",
    "rpc-ui",
    ...(input.ephemeral === true
      ? ["--no-session"]
      : input.sessionPath !== undefined
        ? ["--session", input.sessionPath]
        : []),
    ...launchArgs,
    ...(input.shortLived === true && !launchArgs.includes("--offline") ? ["--offline"] : []),
    ...(runtimeMode !== undefined ? ["--approval-mode", ompApprovalMode(runtimeMode)] : []),
    ...(input.disableExtensions === true ? ["--no-extensions"] : []),
    ...(input.disableTools === true ? ["--no-tools"] : []),
  ];
  if (
    hasT3Extension &&
    input.extensionPath !== undefined &&
    !hasExplicitExtension(args, input.extensionPath)
  ) {
    args.push("--extension", input.extensionPath);
  }
  if (input.configOverlayPath !== undefined) {
    args.push("--config", input.configOverlayPath);
  }
  const env: NodeJS.ProcessEnv = { ...buildPiRpcLaunch(input).env };
  delete env[OMP_APPROVAL_MODE_ENV];
  return {
    args,
    env: {
      ...env,
      COX_NATIVE_PERMISSIONS: "1",
      ...(runtimeMode !== undefined
        ? { [OMP_APPROVAL_MODE_ENV]: ompApprovalMode(runtimeMode) }
        : {}),
    },
  };
};
