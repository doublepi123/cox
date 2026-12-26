import * as Effect from "effect/Effect";
import type {
  EnvironmentId,
  OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@t3tools/contracts";

export const MCP_TOOL_EXPOSURE_HEADER = "cox-tool-exposure";
export const MCP_DEFERRED_PROXY = "deferred-proxy";

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `t3-code` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /** Servers of the agent's own config the session skips, sorted; absent means none. */
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpCommandClient {
  readonly name: string;
  readonly close: () => void;
  readonly active: () => boolean;
  readonly reconnect: Effect.Effect<void>;
}

export interface McpCommandHost {
  readonly agent: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly startupMs?: number;
  readonly singleClient?: (client: McpCommandClient) => void;
}

export interface McpProviderSessionConfig {
  readonly relayCommands?: (
    session: McpProviderSessionConfig,
    host: McpCommandHost,
  ) => Effect.Effect<McpProviderSessionConfig>;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagent?: boolean;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task, or a pull request watch the current goal asked for, will wake this thread. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** Recheck gateway routes before deciding whether a live process can serve this turn. */
  readonly refreshGatewayTools?: (
    thread: OrchestrationV2AppThread,
  ) => Effect.Effect<McpProviderSessionConfig | undefined>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  readonly mcpProject?:
    | { readonly id: ProjectId; readonly servers: ReadonlySet<string> }
    | undefined;
  /**
   * MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Only then should Settings offer sign-in for a failed startup.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
}

export const withCommandsOnFirstUse = (
  session: McpProviderSessionConfig | undefined,
  host: McpCommandHost,
): Effect.Effect<McpProviderSessionConfig | undefined> =>
  session?.relayCommands?.(session, host) ?? Effect.succeed(session);

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
