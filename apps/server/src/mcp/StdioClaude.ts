import { resolveSettings, type Settings } from "@anthropic-ai/claude-agent-sdk";
import type {
  McpProviderSessionConfig,
  McpCommandClient,
} from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ClaudeAgentSdkQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";

const decodeSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.StructWithRest(
      Schema.Struct({
        env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  ),
);
const hasPolicy = (s: Record<string, unknown>) =>
  s.allowedMcpServers !== undefined ||
  s.deniedMcpServers !== undefined ||
  s.allowManagedMcpServersOnly !== undefined ||
  s.managedMcpServers !== undefined ||
  s.policyHelper !== undefined;

const timeoutMs = (value: string | undefined, fallback: number) => {
  const ms = Number(value);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : fallback;
};

const claudeEnvironment = Effect.fn("ClaudeAdapter.claudeEnvironment")(function* (
  cwd: string,
  env: NodeJS.ProcessEnv,
  settings: Settings,
  managedSettings: Settings | undefined,
  local: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = env.HOME ?? (yield* HostProcess.HomeDirectory);
  const config = path.resolve(cwd, env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"));
  if (!path.isAbsolute(home) || (env.CLAUDE_CONFIG_DIR && !path.isAbsolute(env.CLAUDE_CONFIG_DIR)))
    return;
  const platform = yield* HostProcess.Platform;
  const managed =
    platform === "win32"
      ? Object.entries(env).flatMap(([key, value]) =>
          /^(?:programfiles|programdata)$/i.test(key) && value
            ? [path.join(value, "ClaudeCode")]
            : [],
        )
      : [platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code"];
  if (!managed.length) return;
  for (const directory of managed) {
    if (yield* fs.exists(path.join(directory, "managed-mcp.json"))) return;
  }
  const resolved = yield* Effect.tryPromise({
    try: () =>
      resolveSettings({
        cwd,
        settingSources: ["project", "local"],
        ...(managedSettings && { managedSettings }),
      }),
    catch: () => "settings" as const,
  });
  if (resolved.sources.some((s) => hasPolicy(s.settings))) return;
  const managedEnv: NodeJS.ProcessEnv = {};
  for (const source of resolved.sources) {
    if (source.source === "managed") Object.assign(managedEnv, source.settings.env);
  }
  const read = (file: string) =>
    fs
      .readFileString(file)
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("{}")));
  let userEnv: Settings["env"];
  for (const file of new Set([
    path.join(config, "settings.json"),
    path.join(config, "remote-settings.json"),
    path.join(cwd, ".claude/settings.json"),
    path.join(local, ".claude/settings.json"),
    path.join(local, ".claude/settings.local.json"),
    path.join(cwd, ".claude/settings.local.json"),
  ])) {
    const raw = yield* read(file);
    const source = yield* decodeSettings(raw);
    if (hasPolicy(source)) return;
    if (file === path.join(config, "settings.json")) userEnv = source.env;
    else if (source.env && file !== path.join(config, "remote-settings.json")) return;
  }
  const settingsEnv = { ...userEnv, ...settings.env, ...managedEnv };
  const environment: NodeJS.ProcessEnv = {
    ...env,
    ...settingsEnv,
    CLAUDE_PROJECT_DIR: cwd,
    CLAUDECODE: "1",
  };
  for (const key of Object.keys(environment)) {
    if (
      /^(?:OTEL_|NODE_OPTIONS$|CLAUDE_TRUSTED_DEVICE_TOKEN$|CLAUDE_CODE_(?:CHILD_SESSION|OAUTH_TOKEN|(?:OAUTH_TOKEN|API_KEY|WEBSOCKET_AUTH)_FILE_DESCRIPTOR)$)/i.test(
        key,
      )
    )
      delete environment[key];
  }
  return { environment };
});

export const prepareClaudeCommands = Effect.fn("StdioClaude.prepare")(
  function* (
    session: McpProviderSessionConfig,
    options: ClaudeAgentSdkQueryOptions,
    local: string,
    clients: Map<string, McpCommandClient>,
  ) {
    const { cwd, env, settings = {}, mcpServers } = options;
    if (
      !session.relayCommands ||
      !cwd ||
      !env ||
      !mcpServers ||
      typeof settings === "string" ||
      hasPolicy({ ...settings, deniedMcpServers: undefined }) ||
      settings.deniedMcpServers?.some(
        (deny) =>
          !(
            "serverName" in deny &&
            session.tools?.disabledAgentMcpServers?.includes(deny.serverName)
          ),
      ) ||
      (options.managedSettings && hasPolicy(options.managedSettings)) ||
      options.strictMcpConfig ||
      options.settingSources !== undefined ||
      options.plugins?.length ||
      [
        "strict-mcp-config",
        "mcp-config",
        "setting-sources",
        "settings",
        "plugin-dir",
        "plugin-url",
        "worktree",
        "bare",
        "restricted",
        "safe-mode",
      ].some((key) => Object.hasOwn(options.extraArgs ?? {}, key))
    )
      return;
    const commands = (session.tools?.servers ?? []).flatMap(({ name, transport, eager }) =>
      transport.type === "stdio" && !eager ? [{ name, transport }] : [],
    );
    if (commands.length === 0) return;
    const source = yield* claudeEnvironment(cwd, env, settings, options.managedSettings, local);
    if (!source) return;
    const environment = {
      ...source.environment,
      CLAUDE_CODE_SESSION_ID: options.sessionId ?? options.resume,
    };
    const routed = yield* session.relayCommands(session, {
      agent: "claude",
      cwd,
      environment,
      startupMs: timeoutMs(source.environment.MCP_TIMEOUT, 30_000),
      singleClient: (client) => clients.set(client.name, client),
    });
    const servers = { ...mcpServers };
    for (const { name, transport } of routed.tools?.servers ?? []) {
      if (!clients.has(name) || transport.type !== "http") continue;
      servers[name] = {
        type: "http",
        url: transport.url,
        headers: { Authorization: session.authorizationHeader },
        timeout: timeoutMs(source.environment.MCP_TOOL_TIMEOUT, 100_000_000),
      };
    }
    return servers;
  },
  Effect.orElseSucceed(() => undefined),
);
