import {
  ANTIGRAVITY_DEFAULT_MODEL,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ProviderSendTurnInput,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { directoryCandidateNames } from "@t3tools/shared/directoryEntries";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import {
  makeAntigravityStderrHandler,
  makeAntigravityStdoutTransform,
} from "../antigravityAuthSupport.ts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { AcpSessionModeState } from "@t3tools/provider-acp/server/runtimeModel";
import {
  acpPermissionDisposition,
  unknownRecord,
  type AcpRuntimePolicy,
} from "@t3tools/provider-acp/server/clientPolicy";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { T3_MCP_TOOL_NAMES as COX_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import packageJson from "../../../package.json" with { type: "json" };
import type { AntigravityRuntimeAuthMethod } from "../antigravityAuthSupport.ts";
import { ANTIGRAVITY_PLUGIN_MANIFEST_PATHS } from "../Drivers/AntigravitySkills.ts";
import { normalizeAntigravitySessionUpdate } from "./AntigravityProtocol.ts";

export interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  | "authMethodId"
  | "authenticateEagerly"
  | "cancelBehavior"
  | "clientCapabilities"
  | "clientInfo"
  | "onStderr"
  | "resumeMethod"
  | "transformSessionUpdate"
  | "transformStdout"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly onAuthorizationUrl?: (url: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly clientFileReads?: boolean;
  readonly clientCapabilities?: AcpSessionRuntime.AcpSessionRuntimeOptions["clientCapabilities"];
  readonly authMethod?: AntigravityRuntimeAuthMethod;
  /** Servers the profile's own config already loads; agy keeps a session copy as `<name>_<hash>`. */
  readonly profileMcpNames?: ReadonlyArray<string>;
}

export const OPEN_MODEL_ACCESS_RELEASE = "1.5.1";
const SKILLS_CONFIG_HOME_RELEASE = [1, 5, 30] as const;

const antigravityAtLeast = (
  version: string | null | undefined,
  minimum: readonly [number, number, number],
) => {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  if (!match) return false;
  const parsed = match.slice(1).map(Number);
  for (let i = 0; i < minimum.length; i += 1) {
    if (parsed[i]! !== minimum[i]) return parsed[i]! > minimum[i]!;
  }
  return true;
};

export const antigravityExpandsSkillsConfigHome = (version: string | null | undefined) =>
  antigravityAtLeast(version, SKILLS_CONFIG_HOME_RELEASE);

export function antigravitySessionMeta(version: string | undefined, gateway: boolean) {
  const eager = antigravityAtLeast(version, [1, 5, 26]);
  if (!eager && !gateway) return undefined;
  return {
    antigravity: {
      ...(gateway ? { disabledTools: ["generate_image"] } : {}),
      ...(eager ? { eagerMcpServers: ["cox"] } : {}),
    },
  };
}

// agy 1.5.29 dropped `oauth-business`; its Google sign-in now offers Gemini Enterprise itself.
export const antigravityAuthMethodId = (
  authMethod: AntigravityRuntimeAuthMethod,
  initializeResult: EffectAcpSchema.InitializeResponse,
) =>
  authMethod === "oauth-business" &&
  initializeResult.authMethods !== undefined &&
  !initializeResult.authMethods.some((method) => method.id === authMethod)
    ? "oauth-personal"
    : authMethod;

export function antigravityServesCox(version: string): boolean {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (match === null) return true;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major! > 1 || (major === 1 && (minor! > 5 || (minor === 5 && patch! >= 1)));
}

// `agy acp` 1.5.0 steers a running turn with the next prompt; the 1.4 harness queues it.
export function antigravitySteersWithPrompt(
  initializeResult: EffectAcpSchema.InitializeResponse,
): boolean {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(
    initializeResult.agentInfo?.version ?? "",
  );
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 5);
}

export const makeAntigravityAcpRuntime = Effect.fn("makeAntigravityAcpRuntime")(function* (
  input: AntigravityAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  SecureRandom.SecureRandom | Scope.Scope
> {
  const profileMcpNames = new Set(input.profileMcpNames);
  const withoutProfileMcp = <Options extends AcpSessionRuntime.AcpSessionActivationOptions>(
    options: Options,
  ): Options => {
    const filter = (servers: ReadonlyArray<EffectAcpSchema.McpServer> | undefined) =>
      servers?.filter((server) => !("name" in server && profileMcpNames.has(String(server.name))));
    return {
      ...options,
      ...(options.mcpServers === undefined ? {} : { mcpServers: filter(options.mcpServers) }),
      ...(options.acpMcpServers === undefined
        ? {}
        : { acpMcpServers: filter(options.acpMcpServers) }),
      ...(options.httpMcpServers === undefined
        ? {}
        : { httpMcpServers: filter(options.httpMcpServers) }),
    };
  };
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...withoutProfileMcp(input),
      authMethodId: (initializeResult) =>
        antigravityAuthMethodId(input.authMethod ?? "oauth-personal", initializeResult),
      authenticateEagerly: input.authMethod !== "gateway",
      sessionMeta: (result) =>
        antigravitySessionMeta(result.agentInfo?.version, input.authMethod === "gateway"),
      resumeMethod: "resume",
      cancelBehavior: "wait-for-prompt",
      // agy 1.5.22 advertises no mcpCapabilities but accepts the user's HTTP MCP servers.
      acceptsUnadvertisedHttpMcp: true,
      clientInfo: { name: "cox", title: "Cox", version: packageJson.version },
      clientCapabilities: {
        ...input.clientCapabilities,
        // Advertising writes swaps the agent's diff edits for whole-file client_edit_file.
        fs: { readTextFile: input.clientFileReads === true, writeTextFile: false },
        terminal: false,
      },
      transformStdout: makeAntigravityStdoutTransform(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      onStderr: makeAntigravityStderrHandler(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      transformSessionUpdate: normalizeAntigravitySessionUpdate,
    }).pipe(
      Layer.provide(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
      ),
    ),
  );
  const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(context),
  );
  if (profileMcpNames.size === 0) return runtime;
  return {
    ...runtime,
    newSession: (options) => runtime.newSession(options && withoutProfileMcp(options)),
    loadSession: (sessionId, options) =>
      runtime.loadSession(sessionId, options && withoutProfileMcp(options)),
    resumeSession: (sessionId, options) =>
      runtime.resumeSession(sessionId, options && withoutProfileMcp(options)),
    forkSession: (sessionId, options) =>
      runtime.forkSession(sessionId, options && withoutProfileMcp(options)),
  };
});

export function antigravityPermissionMode(runtimeMode: RuntimeMode): string {
  switch (runtimeMode) {
    case "full-access":
      return "yolo";
    case "auto-accept-edits":
      return "auto_edit";
    case "auto":
      return "auto";
    case "approval-required":
      return "default";
  }
}

export function antigravityCliSessionMode(modeId: string, modeState?: AcpSessionModeState): string {
  if (modeId === "auto" && !modeState?.availableModes.some((mode) => mode.id === "auto")) {
    return "default";
  }
  return modeId === "yolo" || modeId === "auto_edit" ? "default" : modeId;
}

// Only calls that name Cox's server: before agy 1.5.8 "Running <tool>" names no server, so another
// MCP server's tool of the same name would pass.
const ANTIGRAVITY_COX_MCP_TITLE = /^Run mcp_cox_(?<tool>[A-Za-z0-9_]+)\??$/;

const ANTIGRAVITY_PROXIED_MCP_TITLE = /^MCP Tool (?<tool>[A-Za-z0-9_]+)\??$/;

function isCoxProxyTarget(tool: string, args: Record<string, unknown> | undefined): boolean {
  if (tool === "cox_tool_search" || COX_MCP_TOOL_NAMES.has(tool)) return true;
  return (
    tool === "cox_tool_call" &&
    typeof args?.name === "string" &&
    COX_MCP_TOOL_NAMES.has(args.name.trim())
  );
}

function isAntigravityCoxMcpRequest(request: EffectAcpSchema.RequestPermissionRequest): boolean {
  const title = request.toolCall.title?.trim() ?? "";
  const rawInput = unknownRecord(request.toolCall.rawInput);
  const proxiedTool = ANTIGRAVITY_PROXIED_MCP_TITLE.exec(title)?.groups?.tool;
  if (proxiedTool !== undefined) {
    return (
      rawInput?.ServerName === "cox" &&
      rawInput.ToolName === proxiedTool &&
      isCoxProxyTarget(proxiedTool, unknownRecord(rawInput.Arguments))
    );
  }
  if (typeof rawInput?.CommandLine === "string") return false;
  const tool = ANTIGRAVITY_COX_MCP_TITLE.exec(title)?.groups?.tool;
  return tool !== undefined && isCoxProxyTarget(tool, rawInput);
}

export function antigravityPermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
) {
  const disposition = acpPermissionDisposition(policy, request);
  if (disposition === "deny") return "deny";
  // Cox authorizes its own MCP server, so Auto and Auto-accept edits run it unasked, as Claude does.
  if (
    (policy.runtimeMode === "auto" || policy.runtimeMode === "auto-accept-edits") &&
    (policy.approvalPolicy === undefined || policy.approvalPolicy === "never") &&
    isAntigravityCoxMcpRequest(request)
  ) {
    return "allow";
  }
  // agy's Auto has already reviewed what it sends; the user decides unless the sandbox forbids it.
  return policy.runtimeMode === "auto" ? "ask" : disposition;
}

export function antigravityModelOptions(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
) {
  const model = configOptions.find((option) => option.id === "model");
  if (model?.type !== "select") return [];
  return model.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options));
}

/** Runtime 1.4 reports thinking as its own option; 1.3 encoded it in the model ID. */
export function antigravityThinkingConfig(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
) {
  const option = configOptions?.find((candidate) => candidate.category === "thought_level");
  return option?.type === "select" ? option : undefined;
}

/**
 * The listed model a runtime 1.3 ID belongs to: 1.4 lists `gemini-3.8-flash` where 1.3 listed
 * `gemini-3.8-flash-high`. The agent still accepts a saved old ID, so pass it through; the
 * current model may have no thinking option.
 */
export function legacyAntigravityFamily(listed: ReadonlyArray<string>, model: string) {
  return listed
    .filter((family) => model.startsWith(`${family}-`))
    .toSorted((left, right) => right.length - left.length)[0];
}

function resolveAntigravityModel(input: {
  readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
  readonly model: string | null | undefined;
  readonly defaultModel?: string | undefined;
}): string | undefined {
  const modelConfig = input.configOptions.find((option) => option.id === "model");
  const current = modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
  if (input.model && input.model !== ANTIGRAVITY_DEFAULT_MODEL) return input.model;
  if (!input.defaultModel) return current;
  const listed = antigravityModelOptions(input.configOptions).map((option) => option.value);
  // A 1.3 ID also sets a thinking level, so the alias selects the family the picker shows.
  return (
    (listed.includes(input.defaultModel)
      ? input.defaultModel
      : legacyAntigravityFamily(listed, input.defaultModel)) ?? current
  );
}

/** Never replace a saved selection with the default returned by a cold resume. */
export const applyAntigravityAcpModelSelection = Effect.fn("applyAntigravityAcpModelSelection")(
  function* <E>(input: {
    readonly runtime: Pick<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      "getConfigOptions" | "setModel" | "setConfigOption"
    >;
    readonly model: string | null | undefined;
    readonly defaultModel?: string | undefined;
    readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
  }): Effect.fn.Return<string | undefined, E> {
    const configOptions = yield* input.runtime.getConfigOptions;
    const modelConfig = configOptions.find((option) => option.id === "model");
    const current = modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
    const resolved = resolveAntigravityModel({
      configOptions,
      model: input.model,
      defaultModel: input.defaultModel,
    });
    const explicit = Boolean(input.model) && input.model !== ANTIGRAVITY_DEFAULT_MODEL;
    if (resolved === undefined || (!explicit && resolved === current)) return current;
    const listed = antigravityModelOptions(configOptions).map((option) => option.value);
    const legacyFamily = listed.includes(resolved)
      ? undefined
      : legacyAntigravityFamily(listed, resolved);
    if (legacyFamily !== undefined) {
      yield* input.runtime
        .setConfigOption("model", resolved, { allowUnlistedValue: true })
        .pipe(Effect.mapError(input.mapError));
      return legacyFamily;
    }
    if (!listed.includes(resolved)) {
      return yield* Effect.fail(
        input.mapError(
          EffectAcpErrors.AcpRequestError.invalidParams(
            `Antigravity model '${resolved}' is unavailable for this Google account. Select an available model.`,
          ),
        ),
      );
    }
    yield* input.runtime.setModel(resolved).pipe(Effect.mapError(input.mapError));
    return resolved;
  },
);

const IMAGE_MIME_TYPES = new Set(["image/bmp", "image/jpeg", "image/png", "image/webp"]);
const AUDIO_MIME_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/mp3",
  "audio/mpeg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
]);
const ANTIGRAVITY_MAX_AUDIO_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/javascript",
  "application/typescript",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/x-sh",
]);
const TEXT_FILE_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".mdx",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".csv",
  ".tsv",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".html",
  ".css",
  ".scss",
  ".less",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".graphql",
  ".svelte",
  ".vue",
  ".log",
  ".diff",
  ".patch",
  ".ini",
  ".conf",
]);
const ANTIGRAVITY_MAX_TEXT_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const ANTIGRAVITY_MAX_INLINE_MEDIA_BYTES = 30 * 1024 * 1024;

export const buildAntigravityPrompt = Effect.fn("buildAntigravityPrompt")(function* (input: {
  readonly input: ProviderSendTurnInput["input"];
  readonly attachments: ProviderSendTurnInput["attachments"];
  readonly attachmentsDir: string;
  readonly promptCapabilities: EffectAcpSchema.AgentCapabilities["promptCapabilities"];
}): Effect.fn.Return<
  ReadonlyArray<EffectAcpSchema.ContentBlock>,
  EffectAcpErrors.AcpError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const blocks: Array<EffectAcpSchema.ContentBlock> = [];
  const text = input.input?.trim();
  if (text) blocks.push({ type: "text", text });
  let totalBytes = 0;
  let inlineMediaBytes = 0;

  for (const attachment of input.attachments ?? []) {
    const isPastedText =
      attachment.type === "file" &&
      "source" in attachment &&
      attachment.source?._tag === "pasted-text";
    // The text already carries the path; keep folded pastes lazy so agents can search without embedding the whole file.
    const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    const image = attachment.type === "image" && IMAGE_MIME_TYPES.has(mimeType);
    const audio = attachment.type === "file" && AUDIO_MIME_TYPES.has(mimeType);
    const pdf = attachment.type === "file" && mimeType === "application/pdf";
    const textFile =
      attachment.type === "file" &&
      (mimeType.startsWith("text/") ||
        TEXT_MIME_TYPES.has(mimeType) ||
        TEXT_FILE_EXTENSIONS.has(path.extname(attachment.name).toLowerCase()));
    const isPathOnly =
      (attachment.type === "image" && (!image || input.promptCapabilities?.image !== true)) ||
      (attachment.type === "file" &&
        (isPastedText ||
          (audio
            ? input.promptCapabilities?.audio !== true
            : pdf || textFile
              ? input.promptCapabilities?.embeddedContext !== true
              : true)));
    const attachmentPath = resolveAttachmentPath({
      attachmentsDir: input.attachmentsDir,
      attachment,
    });
    if (!attachmentPath) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Invalid attachment '${attachment.name}'.`,
      );
    }
    const info = yield* fileSystem
      .stat(attachmentPath)
      .pipe(
        Effect.mapError(() =>
          EffectAcpErrors.AcpRequestError.invalidParams(
            `Could not read attachment '${attachment.name}'.`,
          ),
        ),
      );
    if (info.type !== "File") {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Could not read attachment '${attachment.name}'.`,
      );
    }
    if (isPathOnly) continue;
    const size = Number(info.size);
    const limit = image
      ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      : audio
        ? ANTIGRAVITY_MAX_AUDIO_ATTACHMENT_BYTES
        : pdf
          ? MAX_TOTAL_ATTACHMENT_BYTES
          : ANTIGRAVITY_MAX_TEXT_ATTACHMENT_BYTES;
    if (
      attachment.type === "file" &&
      (size > limit || totalBytes + size > MAX_TOTAL_ATTACHMENT_BYTES)
    ) {
      continue;
    }
    if (
      (image || audio) &&
      size <= limit &&
      inlineMediaBytes + size > ANTIGRAVITY_MAX_INLINE_MEDIA_BYTES
    ) {
      continue;
    }
    totalBytes += size;
    if (size > limit || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Image '${attachment.name}' is too large. Antigravity accepts images up to 10 MiB and 50 MiB of native attachments per message.`,
      );
    }
    const uri = yield* path.toFileUrl(attachmentPath).pipe(
      Effect.map((url) => url.href),
      Effect.mapError(() =>
        EffectAcpErrors.AcpRequestError.invalidParams(`Invalid attachment '${attachment.name}'.`),
      ),
    );
    if (pdf) {
      blocks.push({ type: "resource_link", uri, name: attachment.name, mimeType });
      continue;
    }
    const bytes = yield* fileSystem.stream(attachmentPath, { bytesToRead: limit + 1 }).pipe(
      Stream.runCollect,
      Effect.map((chunks) => Buffer.concat(chunks)),
      Effect.mapError(() =>
        EffectAcpErrors.AcpRequestError.invalidParams(
          `Could not read attachment '${attachment.name}'.`,
        ),
      ),
    );
    totalBytes += bytes.length - size;
    if (image || audio) inlineMediaBytes += bytes.length;
    if (
      bytes.length > limit ||
      totalBytes > MAX_TOTAL_ATTACHMENT_BYTES ||
      inlineMediaBytes > ANTIGRAVITY_MAX_INLINE_MEDIA_BYTES
    ) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Attachment '${attachment.name}' changed while being read and is too large.`,
      );
    }
    if (image) {
      blocks.push({
        type: "image",
        data: Buffer.from(bytes).toString("base64"),
        mimeType: imageMimeTypeFromBytes(bytes) ?? mimeType,
      });
    } else if (audio) {
      blocks.push({ type: "audio", data: Buffer.from(bytes).toString("base64"), mimeType });
    } else {
      const encoding =
        bytes[0] === 0xff && bytes[1] === 0xfe
          ? "UTF-16LE"
          : bytes[0] === 0xfe && bytes[1] === 0xff
            ? "UTF-16BE"
            : "UTF-8";
      const decoded = Option.liftThrowable((data: Uint8Array) =>
        new TextDecoder(encoding, { fatal: true }).decode(data),
      )(bytes);
      // Other encodings and binary data stay path-only so the agent reads them with its own tools.
      if (Option.isNone(decoded) || decoded.value.includes("\0")) {
        totalBytes -= bytes.length;
        continue;
      }
      blocks.push({ type: "resource", resource: { uri, mimeType, text: decoded.value } });
    }
  }
  if (blocks.length === 0) {
    return yield* EffectAcpErrors.AcpRequestError.invalidParams(
      "A turn requires text or supported attachments.",
    );
  }
  return blocks;
});

const decodeAntigravityMcpConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.Record(
        Schema.String,
        Schema.Struct({ disabled: Schema.optional(Schema.Boolean) }),
      ),
    }),
  ),
);

const decodeAntigravityPluginPreferences = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      plugins: Schema.optional(
        Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optional(Schema.Boolean) })),
      ),
    }),
  ),
);

const decodeAntigravityPluginManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ disabled: Schema.optional(Schema.Boolean) })),
);

// agy skips a plugin without a manifest, with one that does not parse, or with
// `"disabled": true` unless config.json enables it.
const isAntigravityPluginLoaded = Effect.fn("isAntigravityPluginLoaded")(function* (
  pluginDirectory: string,
  enabled: boolean | undefined,
) {
  if (enabled === false) return false;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const segments of ANTIGRAVITY_PLUGIN_MANIFEST_PATHS) {
    const raw = yield* fs
      .readFileString(path.join(pluginDirectory, ...segments))
      .pipe(Effect.option);
    if (Option.isNone(raw)) continue;
    const manifest = yield* decodeAntigravityPluginManifest(raw.value.replace(/^\uFEFF/, "")).pipe(
      Effect.option,
    );
    return Option.isSome(manifest) && (manifest.value.disabled !== true || enabled === true);
  }
  return false;
});

const readEnabledMcpNames = Effect.fn("readEnabledMcpNames")(function* (configFile: string) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* fs
    .readFileString(configFile)
    .pipe(Effect.flatMap(decodeAntigravityMcpConfig), Effect.option);
  if (Option.isNone(config)) return [];
  return Object.entries(config.value.mcpServers)
    .filter(([, server]) => server.disabled !== true)
    .map(([name]) => name);
});

export const readAntigravityProfileMcpNames = Effect.fn("readAntigravityProfileMcpNames")(
  function* (profileDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configDirectory = path.join(profileDirectory, "config");
    const names = yield* readEnabledMcpNames(path.join(configDirectory, "mcp_config.json"));

    const pluginsDirectory = path.join(configDirectory, "plugins");
    const plugins = yield* fs.readDirectoryEntries(pluginsDirectory).pipe(
      Effect.map(directoryCandidateNames),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    if (plugins.length === 0) return names;
    const preferences = yield* fs
      .readFileString(path.join(configDirectory, "config.json"))
      .pipe(Effect.flatMap(decodeAntigravityPluginPreferences), Effect.option);
    const pluginPreferences = Option.isSome(preferences) ? preferences.value.plugins : undefined;
    for (const plugin of plugins.toSorted()) {
      const pluginDirectory = path.join(pluginsDirectory, plugin);
      if (
        !(yield* isAntigravityPluginLoaded(pluginDirectory, pluginPreferences?.[plugin]?.enabled))
      ) {
        continue;
      }
      // agy reports a plugin's server as `<plugin>_<server>` in GetMcpServerStates.
      const pluginNames = yield* readEnabledMcpNames(path.join(pluginDirectory, "mcp_config.json"));
      names.push(...pluginNames.map((name) => `${plugin}_${name}`));
    }
    return names;
  },
);

const AntigravityMcpStates = Schema.Struct({
  states: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        spec: Schema.Struct({ serverName: Schema.String }),
        status: Schema.String,
      }),
    ),
  ),
});

const terminalProfileMcpStatuses = new Set([
  "MCP_SERVER_STATUS_READY",
  "MCP_SERVER_STATUS_ERROR",
  "MCP_SERVER_STATUS_DISABLED_BY_ADMIN",
]);

const PROFILE_MCP_EARLY_POLL_DELAYS: ReadonlyArray<Duration.Duration> = [
  Duration.millis(25),
  Duration.millis(50),
  Duration.millis(75),
  Duration.millis(100),
  Duration.millis(125),
  Duration.millis(125),
];
const PROFILE_MCP_STEADY_POLL_DELAY = Duration.millis(250);

// Poll shortly after session setup so fast servers do not sit through a 250ms tick,
// while staying aligned to 250ms/500ms boundaries before settling to the 250ms cadence.
export const antigravityProfileMcpPollSchedule = Schedule.spaced(
  PROFILE_MCP_STEADY_POLL_DELAY,
).pipe(
  Schedule.modifyDelay(({ attempt, duration }) =>
    Effect.succeed(PROFILE_MCP_EARLY_POLL_DELAYS[attempt - 1] ?? duration),
  ),
);

// agy registers profile MCP tools asynchronously. The language server in this process knows
// which servers have settled; the shared schema cache belongs to the whole profile.
export const waitForAntigravityProfileMcpServers = Effect.fn("waitForAntigravityProfileMcpServers")(
  function* (profileDirectory: string, logFile: string) {
    const fs = yield* FileSystem.FileSystem;
    const names = yield* readAntigravityProfileMcpNames(profileDirectory);
    if (names.length === 0) return;

    const log = yield* fs.readFileString(logFile).pipe(Effect.option);
    if (Option.isNone(log)) return;
    const port = Number(
      /^I.* server\.go:\d+\] Language server listening on random port at (\d+) for HTTP\r?$/m.exec(
        log.value,
      )?.[1],
    );
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return;

    const settled = HttpClient.post(
      `http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/GetMcpServerStates`,
      {
        headers: { "Connect-Protocol-Version": "1" },
        body: HttpBody.text("{}", "application/json"),
      },
    ).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AntigravityMcpStates)),
      Effect.map(({ states = [] }) => {
        const complete = new Set(
          states
            .filter(({ status }) => terminalProfileMcpStatuses.has(status))
            .map(({ spec }) => spec.serverName),
        );
        return names.every((name) => complete.has(name));
      }),
      Effect.orElseSucceed(() => true),
    );
    yield* settled.pipe(
      Effect.repeat({ schedule: antigravityProfileMcpPollSchedule, while: (ready) => !ready }),
      Effect.timeoutOption("10 seconds"),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    );
  },
);
