import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts";
import type {
  McpCommandHost,
  McpProviderSessionConfig,
} from "@t3tools/provider-core/server/mcpSession";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as LaunchedChild from "../process/launchedChild.ts";

import * as McpGateway from "./McpGateway.ts";
import { digest, lastingVariables, openCatalogRoute } from "./StdioCatalog.ts";
import { type Connect, connectStdio, makeSharedStdioRoute, type StdioServer } from "./StdioMcp.ts";

const commandEnvironment = (environment: NodeJS.ProcessEnv) => {
  const key = environment.COX_MODEL_SERVICE_KEY;
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name, value]) =>
        !/^(?:COX_AUTH_PASSWORD|COX_MODEL_SERVICE_KEY|COX_CODEX_API_KEY|T3_ACP_MCP_AUTHORIZATION|OPENCODE_SERVER_PASSWORD)$/i.test(
          name,
        ) && !(key && value?.includes(key)),
    ),
  );
};

export class CommandRelay extends Context.Service<
  CommandRelay,
  {
    readonly relay: (
      session: McpProviderSessionConfig,
      host: McpCommandHost,
    ) => Effect.Effect<McpProviderSessionConfig>;
  }
>()("cox/mcp/CommandRelay") {}

const make = Effect.gen(function* () {
  const gateway = yield* McpGateway.McpGateway;
  const agentScope = yield* AgentScope;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const directory = path.join((yield* ServerConfig.ServerConfig).stateDir, "mcp-catalogs");
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | Digest.Digest | SecureRandom.SecureRandom
  >();
  const crypto = yield* SecureRandom.SecureRandom;
  const hash = yield* Digest.Digest;
  const runFork = Effect.runForkWith(context);
  const launch =
    platform === "linux" ? LaunchedChild.makeLaunch(spawner) : LaunchedChild.spawnNative;

  const start = Effect.fn("CommandRelay.start")(function* (
    session: McpProviderSessionConfig,
    { transport }: StdioServer,
    { agent, cwd }: McpCommandHost,
    env: NodeJS.ProcessEnv,
    push: Parameters<Connect>[0],
  ) {
    const command = yield* resolveSpawnCommand(transport.command, transport.args, { env });
    const scoped =
      platform === "win32"
        ? undefined
        : yield* agentScope.wrap({ ...command, name: "mcp", shared: true, env });
    const windowsOptions = {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"] as const,
      shell: command.shell,
      windowsHide: true,
    };
    const child = scoped
      ? launch(scoped.command, scoped.args, {
          cwd,
          env,
          detached: true,
          stdio: ["pipe", "pipe", "ignore"],
        })
      : LaunchedChild.spawnNative(command.command, command.args, windowsOptions);
    child.stderr?.resume();
    child.once("spawn", () => {
      const unregister =
        child.pid && agentScope.processes?.register(child.pid, agent, session.threadId);
      if (unregister) child.once("exit", unregister);
    });
    const { unit } = scoped ?? {};
    if (unit) {
      child.once("exit", () => runFork(agentScope.stop(unit, { stopDelay: "2 seconds" })));
    }
    return connectStdio(child, push);
  });

  return CommandRelay.of({
    relay: Effect.fn("CommandRelay.relay")(function* (session, host) {
      const { tools } = session;
      const routes = yield* gateway.stdio(session.threadId, session.providerSessionId);
      if (!tools || !routes) return session;
      const servers = yield* Effect.forEach(
        tools.servers,
        Effect.fnUntraced(function* ({ name, transport, eager }) {
          if (transport.type !== "stdio" || eager)
            return { name, transport, ...(eager && { eager }) };
          const server = { name, transport };
          const env = {
            ...commandEnvironment(host.environment),
            ...mcpServerVariableRecord(transport.env),
            [PortScanner.AGENT_THREAD_ENV]: session.threadId,
            COX_THREAD_ID: session.threadId,
            [PortScanner.AGENT_MCP_SERVER_ENV]: "1",
          };
          const key = [host.agent, session.providerInstanceId, session.mcpProject?.id, host.cwd];
          const id = host.singleClient
            ? "~" + (yield* crypto.uuidV4())
            : "~" + (yield* digest(hash, [key, lastingVariables(env), name, transport]));
          if (!routes.has(id)) {
            const open = openCatalogRoute({
              server,
              session,
              directory,
              environment: env,
              ...(host.startupMs && { startupMs: host.startupMs }),
              key,
              connect: (push) =>
                Effect.runPromiseWith(context)(start(session, server, host, env, push)),
            });
            const route = host.singleClient
              ? yield* open.pipe(Effect.provideContext(context))
              : yield* makeSharedStdioRoute(server, open.pipe(Effect.provideContext(context)));
            if (
              routes.has(id) ||
              (yield* gateway.stdio(session.threadId, session.providerSessionId)) !== routes
            ) {
              route.close();
            } else {
              routes.set(id, route);
              host.singleClient?.({
                active: () => routes.get(id) === route,
                reconnect: route.reconnect,
                name,
                close: () => {
                  routes.delete(id);
                  route.close();
                },
              });
            }
          }
          return {
            name,
            transport: {
              type: "http",
              url: `${session.endpoint}/up/${id}`,
              headers: [
                { name: "Authorization", value: session.authorizationHeader, sensitive: true },
              ],
            },
          } satisfies ResolvedMcpServer;
        }),
      );
      return { ...session, tools: { ...tools, servers } };
    }),
  });
});

export const layer = Layer.effect(CommandRelay, make);
