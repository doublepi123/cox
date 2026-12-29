// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- Pi runs this extension in its own Node process without Effect.
// oxlint-disable t3code/no-global-process-runtime -- Pi runs this extension in its own Node process without Effect.
import {
  stripFrontmatter,
  type BeforeAgentStartEvent,
  type BeforeAgentStartEventResult,
  type CompactionResult,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Type } from "typebox";
import { piMcpConfig } from "./mcpExtensionSource.ts";

const ANTHROPIC_FAST_MODE_MODELS = new Set<string>(piMcpConfig.ANTHROPIC_FAST_MODE_MODELS);
const PI_SKILL_MENTION_PATTERN = new RegExp(piMcpConfig.SKILL_MENTION_PATTERN, "gu");
const PI_SKILL_TRAILING_PUNCTUATION = new Set(piMcpConfig.SKILL_TRAILING_PUNCTUATION);
const PI_CURRENCY_NAME_PATTERN = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/;
const PROTOCOL = "2025-06-18";
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set<string>(piMcpConfig.FILE_CHANGE_TOOLS);
const BRIDGE_INSTRUCTIONS =
  "Every Cox tool named in these instructions maps only to mcp__cox__<name>. Use full names such as mcp__cox__orchestrator_capabilities, mcp__cox__delegate_task, and mcp__cox__task_status, never a same-named native tool. mcp__cox__delegate_task takes the work in task, not prompt. Discover optional tools with tool_search using their full mcp__cox__ names (source: extension, not mcp); if search is unavailable, use the declared full names. Prefer an available native subagent extension; Pi without one uses Cox delegation. Never invent native task or silently switch delegation tools after an error, exclusion, or denial.";

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(piMcpConfig.RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

function isInside(root: string, target: string): boolean {
  return (
    target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep) && target !== root
  );
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

// Pi resolves edit/write paths as written since 1.11.0; earlier versions stripped a leading @ and
// normalized Unicode spaces. Leave Windows shell aliases, device paths, and ambiguous names for confirmation.
function resolveEditPath(input: string, cwd: string, legacy: boolean): string | undefined {
  let path = input;
  if (legacy) {
    path = path.replace(UNICODE_SPACES, " ");
    if (path.startsWith("@")) path = path.slice(1);
  }
  if (path === "~") path = NodeOS.homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
    path = NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) {
    try {
      path = NodeURL.fileURLToPath(path);
    } catch {
      return;
    }
    return resolveValidatedEditPath(path, cwd);
  }
  return resolveValidatedEditPath(path, cwd);
}

function resolveValidatedEditPath(path: string, cwd: string): string | undefined {
  if (path.length === 0 || path.includes("\0")) return;
  if (process.platform === "win32") {
    if (path.startsWith("/") || path.startsWith("\\") || /^[a-z]:(?![\\/])/i.test(path)) return;
    const segments = path.replace(/^[a-z]:/i, "").split(/[\\/]/);
    if (
      segments.some(
        (segment) =>
          segment !== "." &&
          segment !== ".." &&
          (/[. ]$/.test(segment) ||
            /[:<>"|?*]/.test(segment) ||
            /^(con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(segment)),
      )
    )
      return;
  }
  return NodePath.resolve(cwd, path);
}

function pathVariants(path: string): string[] {
  const decomposed = path.normalize("NFD");
  return [
    path,
    path.replace(/ (AM|PM)\./gi, "\u202F$1."),
    decomposed,
    path.replace(/'/g, "\u2019"),
    decomposed.replace(/'/g, "\u2019"),
  ];
}

function readPathForms(path: string): string[] {
  return [...pathVariants(path), ...pathVariants(path.replace(UNICODE_SPACES, " "))];
}

function editPathCandidates(toolName: string, input: string, cwd: string): string[] | undefined {
  const candidates = new Set<string>();
  const add = (value: string, legacy: boolean): boolean => {
    const target = resolveEditPath(value, cwd, legacy);
    if (target === undefined) return false;
    candidates.add(target);
    return true;
  };
  if (!add(input, true) || !add(input, false)) return;
  if (toolName !== "edit") return [...candidates];
  const forms = input.startsWith("file://")
    ? (() => {
        try {
          return readPathForms(NodeURL.fileURLToPath(input));
        } catch {
          return undefined;
        }
      })()
    : readPathForms(input);
  if (forms === undefined) return;
  for (const spelling of forms) {
    if (input.startsWith("file://")) {
      const target = resolveValidatedEditPath(spelling, cwd);
      if (target === undefined) return;
      candidates.add(target);
    } else if (!add(spelling, false)) {
      return;
    }
  }
  return [...candidates];
}

async function isSafeEditTarget(
  target: string,
  cwd: string,
  root: string,
  allowMissing: boolean,
): Promise<boolean> {
  if (!isInside(cwd, target) && !isInside(root, target)) return false;
  let candidate = target;
  for (;;) {
    const real = await NodeFSP.realpath(candidate).catch((error: NodeJS.ErrnoException) => {
      if (allowMissing && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (real !== undefined) {
      if (candidate === target) {
        if (!isInside(root, real)) return false;
        const file = await NodeFSP.stat(real);
        return file.isFile() && file.nlink === 1;
      }
      return (real === root || isInside(root, real)) && (await NodeFSP.stat(real)).isDirectory();
    }
    // A dangling symlink is an existing entry even though realpath returned ENOENT.
    const exists = await NodeFSP.lstat(candidate).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    const parent = NodePath.dirname(candidate);
    if (exists || parent === candidate) return false;
    candidate = parent;
  }
}

async function isWorkspaceEdit(toolName: string, input: unknown, cwd: string): Promise<boolean> {
  if (
    typeof input !== "object" ||
    input === null ||
    !("path" in input) ||
    typeof input.path !== "string" ||
    typeof cwd !== "string" ||
    !NodePath.isAbsolute(cwd)
  )
    return false;
  try {
    const launchCwd = process.cwd();
    const root = await NodeFSP.realpath(launchCwd);
    if (cwd !== launchCwd && (await NodeFSP.realpath(cwd)) !== root) return false;
    const targets = editPathCandidates(toolName, input.path, cwd);
    if (targets === undefined) return false;
    if (toolName === "write") {
      for (const target of targets) {
        if (!(await isSafeEditTarget(target, cwd, root, true))) return false;
      }
      return true;
    }
    let existing = 0;
    for (const target of targets) {
      const present = await NodeFSP.lstat(target).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      );
      if (!present) continue;
      if (!(await isSafeEditTarget(target, cwd, root, false))) return false;
      existing++;
    }
    return existing > 0;
  } catch {
    return false;
  }
}

// T3 keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2).slice(0, 4_000);
  } catch {
    return String(input).slice(0, 4_000);
  }
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\n")) {
      const trimmed = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (trimmed.length === 0) continue;
      const parsed = JSON.parse(trimmed) as JsonRpcResponse;
      if (parsed.id !== undefined || parsed.result !== undefined || parsed.error !== undefined) {
        return parsed;
      }
    }
    throw new Error("MCP SSE response had no JSON-RPC payload.");
  }
  return JSON.parse(body) as JsonRpcResponse;
}

function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = Type.Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (
        part?.type === "image" &&
        typeof part.data === "string" &&
        typeof part.mimeType === "string"
      ) {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

function mcpScriptResult(result: JsonValue) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" && result !== null && "isError" in result && result.isError === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}`,
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (method: string, params?: unknown, signal?: AbortSignal) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      ...(signal === undefined ? {} : { signal }),
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`MCP ${method} failed (${response.status}): ${body.slice(0, 400)}`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? `MCP ${method} returned an error`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      ...(signal === undefined ? {} : { signal }),
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      sessionId = undefined;
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "cox-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      return request("tools/call", { name, arguments: args }, signal);
    },
  };
}

export default async function t3McpExtension(
  pi: ExtensionAPI,
  options?: {
    readonly orchestrationInstructions?: string;
    readonly bridgeInstructions?: string;
    readonly appendSystemPrompt?: boolean;
  },
) {
  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and T3 drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (
      ctx.isProjectTrusted() ||
      process.argv.some((arg) => arg === "--no-approve" || arg === "-na")
    )
      return;
    ctx.ui.notify(
      `Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for ${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Cox settings; to keep them off without this notice, add --no-approve.`,
      "warning",
    );
  });

  // Mentions in inline handoff history are history, not this turn's skill. The boundary is for the
  // next input only, and only if no other extension changed its length, or it could hide a skill.
  let inlineContext: { length: number; promptLength: number } | undefined;
  pi.registerCommand?.(piMcpConfig.INLINE_CONTEXT_COMMAND, {
    description: "Tell T3 Code's skill loader how much of the next prompt is earlier conversation",
    handler: async (args) => {
      const [length = 0, promptLength = 0] = args.trim().split(" ").map(Number);
      inlineContext = { length, promptLength };
    },
  });

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    const context = inlineContext;
    inlineContext = undefined;
    const ownText =
      context?.promptLength === event.text.length ? event.text.slice(context.length) : event.text;
    if (!/\p{Sc}/u.test(ownText)) return;
    const commands = pi.getCommands().filter((command) => command.source === "skill");
    const nativeSkill = /^\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    for (const match of ownText.matchAll(PI_SKILL_MENTION_PATTERN)) {
      // Trim prose punctuation in one pass; a regex boundary here rescans long punctuation runs.
      const token = match[1] ?? "";
      let end = token.length;
      while (end > 0 && PI_SKILL_TRAILING_PUNCTUATION.has(token.charAt(end - 1))) end--;
      const name = token.slice(0, end);
      if (name === "" || seen.has(name) || PI_CURRENCY_NAME_PATTERN.test(name)) continue;
      const command = commands.find((candidate) => candidate.name === "skill:" + name);
      if (command === undefined) continue;
      seen.add(name);
      const path = command.sourceInfo.path;
      try {
        const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
        blocks.push(
          `<skill name="${name}" location="${path}">\nReferences are relative to ${NodePath.dirname(path)}.\n\n${body}\n</skill>`,
        );
      } catch {
        ctx.ui.notify(`Could not load skill ${name} from ${path}.`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\n\n" + blocks.join("\n\n"),
      ...(event.images === undefined ? {} : { images: event.images }),
    };
  });

  let serviceTier: string | undefined;
  const gatewayServiceTiers: Record<string, readonly string[]> = JSON.parse(
    process.env.COX_MODEL_SERVICE_TIERS || "{}",
  );
  pi.registerCommand?.(piMcpConfig.SERVICE_TIER_COMMAND, {
    description: "Set the service tier Cox sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  // Off until T3 asks, so the status exists only while background compaction is on.
  let reportsCompactionPoint = false;
  const reportCompactionPoint = (
    model: ExtensionContext["model"],
    ctx: ExtensionContext,
    cleared = false,
  ) => {
    if (!reportsCompactionPoint) return;
    const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
    const compaction = settings?.compaction ?? {};
    const key = model === undefined ? undefined : model.provider + "/" + model.id;
    const reserve =
      settings === undefined || key === undefined || compaction.enabled === false
        ? undefined
        : (compaction.modelOverrides?.[key]?.reserveTokens ??
          compaction.reserveTokens ??
          piMcpConfig.DEFAULT_COMPACTION_RESERVE_TOKENS);
    const tokens =
      reserve === undefined || model === undefined ? 0 : (model.contextWindow ?? 0) - reserve;
    ctx.ui.setStatus(
      piMcpConfig.COMPACTION_POINT_STATUS,
      tokens > 0 || cleared
        ? JSON.stringify({ model: key, tokens, cleared: cleared || undefined })
        : undefined,
    );
  };
  pi.on("agent_start", (_event, ctx) => reportCompactionPoint(ctx.model, ctx));
  const invalidateCompaction = (model: ExtensionContext["model"], ctx: ExtensionContext) => {
    const cleared = preparedCompaction !== undefined;
    preparedCompaction = undefined;
    reportCompactionPoint(model, ctx, cleared);
  };
  pi.on("model_select", (event, ctx) => invalidateCompaction(event.model, ctx));
  pi.on("session_shutdown", (event, ctx) => {
    // A reload replaces the extension but keeps the same session and model.
    if (event.reason === "reload") invalidateCompaction(undefined, ctx);
  });
  pi.registerCommand?.(piMcpConfig.COMPACTION_POINT_COMMAND, {
    description: "Report where Pi compacts, for T3 Code's background compaction",
    handler: async (args, ctx) => {
      reportsCompactionPoint = args.trim() !== "off";
      if (reportsCompactionPoint) reportCompactionPoint(ctx.model, ctx);
      else ctx.ui.setStatus(piMcpConfig.COMPACTION_POINT_STATUS, undefined);
    },
  });

  // A compaction T3 ran on a copy of this session while it worked. Pi keeps every entry from
  // firstKeptEntryId on, so it is used only while the copy's cut and last entry are still on the
  // branch. A later context edit can replace or remove a message the summary already covers.
  type PreparedCompaction = {
    sessionFile: string;
    model: string;
    leafId: string;
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    estimatedTokensAfter: number;
    usage?: CompactionResult["usage"];
    details?: CompactionResult["details"];
  };
  let preparedCompaction: PreparedCompaction | undefined;
  pi.registerCommand?.(piMcpConfig.PREPARED_COMPACTION_COMMAND, {
    description: "Hand Pi a compaction T3 Code prepared on a copy of this session",
    handler: async (args) => {
      const encoded = args.trim();
      preparedCompaction = encoded
        ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))
        : undefined;
    },
  });
  pi.on("session_compact", () => {
    preparedCompaction = undefined;
  });
  pi.on("session_before_compact", (event, ctx) => {
    if (event.customInstructions) return;
    const prepared = preparedCompaction;
    if (prepared === undefined) return;
    if (ctx.model?.provider + "/" + ctx.model?.id !== prepared.model) return;
    if (ctx.sessionManager.getSessionFile() !== prepared.sessionFile) return;
    const entries = event.branchEntries;
    const leaf = entries.findIndex((entry) => entry.id === prepared.leafId);
    const kept = entries.findIndex((entry) => entry.id === prepared.firstKeptEntryId);
    if (leaf === -1 || kept === -1 || kept > leaf) return;
    if (
      entries
        .slice(leaf + 1)
        .some((entry) => entry.type === "compaction" || entry.type === "context_edit")
    )
      return;
    // Everything since the cut stays, so skip a copy that would leave Pi over its compaction point.
    const after =
      prepared.estimatedTokensAfter +
      Math.max(0, event.preparation.tokensBefore - prepared.tokensBefore);
    const contextWindow = ctx.model?.contextWindow;
    const reserve = event.preparation.settings?.reserveTokens;
    if (!Number.isFinite(reserve) || reserve < 0) return;
    // Written so a missing or non-numeric value never counts as fitting.
    const point = (contextWindow ?? Number.NaN) - reserve;
    const room =
      event.reason === "threshold"
        ? Math.min(event.preparation.settings.keepRecentTokens ?? 0, point / 10)
        : 0;
    if (!(after < point - room)) return;
    return {
      compaction: {
        summary: prepared.summary,
        firstKeptEntryId: prepared.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        ...(prepared.usage === undefined ? {} : { usage: prepared.usage }),
        ...(prepared.details === undefined ? {} : { details: prepared.details }),
      },
    };
  });

  // An image whose declared type disagrees with its bytes makes Anthropic reject the request, and it
  // stays in history. Relabel every image from its bytes before each model call, including older ones.
  const imageMimeType = (data: string): string | undefined => {
    const bytes = Buffer.from(data.slice(0, 16), "base64");
    const startsWith = (signature: readonly number[], offset = 0) =>
      signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
    if (
      startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
      startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    )
      return "image/gif";
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8))
      return "image/webp";
    return undefined;
  };
  pi.on("context", (event) => {
    let changed = false;
    const messages = event.messages.map((message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return message;
      let relabelled = false;
      const next = content.map((block) => {
        if (block?.type !== "image" || typeof block.data !== "string") return block;
        const mimeType = imageMimeType(block.data);
        if (mimeType === undefined || mimeType === block.mimeType) return block;
        relabelled = true;
        return { ...block, mimeType };
      });
      if (!relabelled) return message;
      changed = true;
      return { ...message, content: next };
    });
    if (changed) return { messages };
  });

  // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
  // previous response's usage even when a fork's instructions/tools differ,
  // then reserves almost all remaining context for output. OpenRouter can
  // reject even a short conversation. Remove this cap when Pi accounts for
  // the current request prefix reliably (api/simple-options + utils/estimate).
  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const model = ctx.model as { provider: string; id: string; serviceTiers?: unknown } | undefined;
    const tiers = model?.serviceTiers;
    const gatewayTiers =
      model?.provider === "cox" ? gatewayServiceTiers["cox/" + model.id] : undefined;
    const advertised =
      serviceTier !== undefined &&
      (Array.isArray(gatewayTiers)
        ? gatewayTiers.includes(serviceTier)
        : Array.isArray(tiers) && tiers.some((tier) => tier?.id === serviceTier));
    if (serviceTier === "fast" && ctx.model?.api === "anthropic-messages") {
      if (advertised || (tiers == null && ANTHROPIC_FAST_MODE_MODELS.has(ctx.model.id))) {
        replacement.speed = "fast";
        changed = true;
      }
    } else if (advertised) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. T3's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi
      .getAllTools()
      .some(
        (tool) =>
          tool.name === "tool_search" &&
          tool.sourceInfo?.source === "builtin" &&
          ["builtin:tool-search", "<builtin:tool-search>"].includes(tool.sourceInfo.path),
      );
  const isBuiltinTool = (name: string) =>
    (pi.getAllTools?.() ?? []).some(
      (tool) =>
        tool.name === name &&
        tool.sourceInfo?.source === "builtin" &&
        (tool.sourceInfo.path === "builtin:" + name ||
          tool.sourceInfo.path === "<builtin:" + name + ">"),
    );

  const readOnlyMcpTools = new Set<string>();
  const isReadOnlyMcpTool = (name: string) => {
    const extensionPath = env(piMcpConfig.EXTENSION_PATH_ENV);
    if (
      extensionPath === undefined ||
      !readOnlyMcpTools.has(name) ||
      typeof pi.getAllTools !== "function"
    )
      return false;
    // A user extension may own the same name. Only our registered HTTP bridge
    // may inherit the canonical T3 server's read-only annotation.
    return pi
      .getAllTools()
      .some(
        (tool) =>
          tool.name === name &&
          typeof tool.sourceInfo?.path === "string" &&
          NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath),
      );
  };

  pi.on("tool_call", async (event, ctx) => {
    const native = pi as unknown as { getPermissionPreset?: () => string | undefined };
    if (env("COX_NATIVE_PERMISSIONS") === "1" && native.getPermissionPreset?.() !== undefined)
      return;
    const mode = runtimeMode();
    if (mode === "full-access") return;
    const { toolName, input } = event;
    if (toolName === "tool_search" && hasBuiltinToolSearch()) return;
    if (READ_ONLY_TOOLS.has(toolName) && isBuiltinTool(toolName)) return;
    if (isReadOnlyMcpTool(toolName)) return;
    if (
      mode === "auto-accept-edits" &&
      FILE_CHANGE_TOOLS.has(toolName) &&
      isBuiltinTool(toolName) &&
      (await isWorkspaceEdit(toolName, input, ctx.cwd))
    )
      return;
    const approved = await ctx.ui.confirm(
      `Allow ${event.toolName}?`,
      toolInputSummary(event.input),
      ctx.signal === undefined ? {} : { signal: ctx.signal },
    );
    if (!approved) {
      return { block: true, reason: `${event.toolName} was declined in Cox.` };
    }
  });

  const endpoint = env(piMcpConfig.URL_ENV);
  const token = env(piMcpConfig.TOKEN_ENV);
  const onBeforeAgentStart = pi.on as unknown as (
    event: "before_agent_start",
    handler: (
      event: BeforeAgentStartEvent,
      ctx: ExtensionContext,
    ) => BeforeAgentStartEventResult | undefined | Promise<BeforeAgentStartEventResult | undefined>,
    options?: { readonly runLast?: boolean },
  ) => unknown;
  const installGuidance = (reconcile?: (ctx: ExtensionContext) => Promise<void>) => {
    onBeforeAgentStart(
      "before_agent_start",
      async (event, ctx) => {
        await reconcile?.(ctx);
        const baseOrchestration =
          options?.orchestrationInstructions ??
          (pi.getActiveTools().includes("subagent")
            ? piMcpConfig.ORCHESTRATION_INSTRUCTIONS
            : piMcpConfig.DELEGATE_ONLY_INSTRUCTIONS);
        const withBrowser =
          env(piMcpConfig.BROWSER_TOOLS_ENV) === "1" &&
          !baseOrchestration.includes(piMcpConfig.BROWSER_INSTRUCTIONS)
            ? baseOrchestration + "\n\n" + piMcpConfig.BROWSER_INSTRUCTIONS
            : baseOrchestration;
        const instructions =
          withBrowser + "\n\n" + (options?.bridgeInstructions ?? BRIDGE_INSTRUCTIONS);
        const sections = event.systemPromptOptions?.sections;
        if (
          !options?.appendSystemPrompt &&
          sections &&
          typeof sections === "object" &&
          event.systemPromptOptions?.forceSystemPrompt === undefined
        ) {
          sections.cox_orchestration = instructions;
          return undefined;
        }
        return { systemPrompt: event.systemPrompt + "\n\n" + instructions };
      },
      options?.appendSystemPrompt ? { runLast: true } : undefined,
    );
  };
  if (endpoint === undefined || token === undefined) {
    if (options?.orchestrationInstructions !== undefined) installGuidance();
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify(
        "cox MCP unavailable: T3_MCP_URL or T3_MCP_BEARER_TOKEN is missing.",
        "warning",
      );
    });
    return {
      ensureReady: async () => undefined,
      getHealth: () => ({
        connected: false,
        available: false,
        coxOrchestrationReady: false,
        reason: "missing-credentials",
        tools: [],
      }),
    };
  }

  // Tool exposure arrived with registerMcpServer in Pi 0.99. Keep the HTTP
  // bridge as the credential owner: mcp.json overrides native registrations.
  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  const directTools = new Set(["orchestrator_capabilities", "delegate_task", "task_status"]);
  let deferOptionalTools = supportsExposure;
  let catalog: ReadonlyArray<McpTool> = [];
  let connected = false;
  let selectedModel: ExtensionContext["model"];

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;

  const registerTools = () => {
    const prefixes = ["mcp__cox__"];
    readOnlyMcpTools.clear();
    for (const tool of catalog) {
      const name = tool.name;
      for (const prefix of prefixes) {
        if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(`${prefix}${name}`);
        const exposure = deferOptionalTools && !directTools.has(name) ? "deferred" : "direct";
        pi.registerTool({
          name: `${prefix}${name}`,
          label: name,
          description: tool.description ?? name,
          parameters: jsonSchemaToTypebox(tool.inputSchema),
          ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
          ...(supportsExposure ? { exposure } : {}),
          async execute(_toolCallId, params, signal) {
            const result = await client.callTool(
              name,
              (params ?? {}) as Record<string, unknown>,
              signal,
            );
            const content = mcpModelContent(result);
            const errorFlag = isMcpToolError(result) ? { isError: true } : {};
            if (
              errorFlag.isError &&
              !content.some((part) => part.type === "text" && part.text.length > 0)
            ) {
              content.push({ type: "text", text: "MCP tool cox/" + name + " returned an error" });
            }
            return {
              content,
              ...(result === undefined ? {} : { structuredContent: mcpScriptResult(result) }),
              details: { server: "cox", tool: name, ...errorFlag },
              ...errorFlag,
            };
          },
        });
      }
    }
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      catalog = await client.listTools(signal);
      registerTools();
      connected = true;
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns the T3 namespace even when
  // mcp.json configures it; retry a failed connection at session_start.
  await ensureStarted().catch(() => undefined);

  const reconcileDiscovery = (ctx?: Pick<ExtensionContext, "model">) => {
    selectedModel = ctx?.model;
    let active = pi.getActiveTools();
    const builtinSearch = supportsExposure && hasBuiltinToolSearch();
    if (builtinSearch && !active.includes("tool_search")) {
      pi.setActiveTools([...active, "tool_search"]);
      active = pi.getActiveTools();
    }
    const hasToolSearch = builtinSearch && active.includes("tool_search");
    const exposureChanged = deferOptionalTools !== hasToolSearch;
    deferOptionalTools = hasToolSearch;
    if (exposureChanged) registerTools();
    // Completion gateways can silently drop calls to undeclared tools named
    // in history or guidance. Eagerly load T3 schemas, including after tree
    // restores, while retaining deferred exposure for Pi's allowlist rules.
    // Pi still applies --tools/--exclude-tools to this active loadout.
    const required = catalog
      .filter(
        (tool) =>
          directTools.has(tool.name) || !hasToolSearch || ctx?.model?.api === "openai-completions",
      )
      .map((tool) => "mcp__cox__" + tool.name);
    const missing = required.filter((name) => !active.includes(name));
    if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
  };

  const startAndReconcile = async (ctx: ExtensionContext, useModel = true) => {
    try {
      await ensureStarted();
      reconcileDiscovery(useModel ? ctx : undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`cox MCP unavailable: ${message}`, "warning");
    }
  };

  pi.on("session_tree", async (_event, ctx) => startAndReconcile(ctx));
  pi.on("model_select", async (_event, ctx) => startAndReconcile(ctx));
  pi.on("session_start", async (_event, ctx) => startAndReconcile(ctx, false));
  pi.on("context", async (_event, ctx) => {
    await startAndReconcile(ctx);
  });
  const nativeDiscovery = pi as unknown as {
    registerLazyToolActivator?: (activate: (name: string) => boolean) => void;
  };
  nativeDiscovery.registerLazyToolActivator?.((name) => {
    const path = env(piMcpConfig.EXTENSION_PATH_ENV);
    if (path === undefined || !catalog.some((tool) => "mcp__cox__" + tool.name === name))
      return false;
    const tool = pi.getAllTools().find((tool) => tool.name === name);
    if (!tool || NodePath.resolve(tool.sourceInfo.path) !== NodePath.resolve(path)) return false;
    reconcileDiscovery({ model: selectedModel });
    if (!pi.getActiveTools().includes(name)) pi.setActiveTools([...pi.getActiveTools(), name]);
    return pi.getActiveTools().includes(name);
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  installGuidance(startAndReconcile);

  return {
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      await ensureStarted();
      const result = await client.callTool(name, args, signal);
      return {
        content: mcpModelContent(result),
        ...(result === undefined ? {} : { structuredContent: mcpScriptResult(result) }),
        isError: isMcpToolError(result),
      };
    },
    async ensureReady() {
      await ensureStarted();
      reconcileDiscovery({ model: selectedModel });
    },
    getHealth() {
      const registered = pi.getAllTools();
      const active = new Set(pi.getActiveTools());
      const searchReady = hasBuiltinToolSearch() && active.has("tool_search");
      const names = new Set([...directTools, ...catalog.map((tool) => tool.name)]);
      const tools = [...names].map((name) => {
        const fullName = "mcp__cox__" + name;
        const tool = registered.find((candidate) => candidate.name === fullName);
        const path = env(piMcpConfig.EXTENSION_PATH_ENV);
        const owned =
          tool !== undefined &&
          path !== undefined &&
          NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(path);
        const exposure = tool?.exposure as string | undefined;
        const lazy =
          (tool as { allowLazyActivation?: boolean } | undefined)?.allowLazyActivation !== false;
        const status = !catalog.some((candidate) => candidate.name === name)
          ? "missing-catalog"
          : tool === undefined
            ? "excluded"
            : !owned
              ? "replaced"
              : exposure === "hidden"
                ? "excluded"
                : active.has(fullName)
                  ? "active"
                  : !directTools.has(name) &&
                      searchReady &&
                      lazy &&
                      ["deferred", "search"].includes(exposure ?? "")
                    ? "searchable"
                    : "inactive";
        return { name: fullName, core: directTools.has(name), status };
      });
      return {
        connected,
        searchReady,
        available:
          connected &&
          tools.every((tool) => ["active", "searchable", "excluded"].includes(tool.status)),
        coxOrchestrationReady:
          connected &&
          tools.every((tool) =>
            tool.core
              ? tool.status === "active"
              : ["active", "searchable", "excluded"].includes(tool.status),
          ),
        tools,
      };
    },
  };
}
