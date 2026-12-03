import { spawn, type ChildProcess } from "node:child_process";
import * as NodeFS from "node:fs";
import { createServer } from "node:net";
import * as NodePath from "node:path";
import { performance } from "node:perf_hooks";
import { scheduler } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { loadRepoEnv } from "./lib/public-config.ts";
import { acquireDevRunnerLock } from "./lib/dev-runner-lock.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const modes = ["dev", "dev:server", "dev:web"] as const;
type DevMode = (typeof modes)[number];

export function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Expected a port between 1024 and 65535, got ${JSON.stringify(value)}.`);
  }
  return port;
}

export function createDevConfig(
  mode: string = "dev",
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  root: string = repoRoot,
) {
  if (!modes.includes(mode as DevMode)) throw new Error(`Unsupported development mode: ${mode}`);
  const serverPort = parsePort(env.COX_SERVER_PORT, 4773);
  const webPort = parsePort(env.COX_WEB_PORT, 5733);
  if (serverPort === webPort) throw new Error("Server and Web ports must be different.");
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    COX_HOME: NodePath.join(root, ".cox"),
    T3CODE_HOME: NodePath.join(root, ".cox"),
    COX_HOST: "127.0.0.1",
    T3CODE_HOST: "127.0.0.1",
    COX_PORT: String(serverPort),
    T3CODE_PORT: String(serverPort),
    HOST: "127.0.0.1",
    PORT: String(webPort),
    T3CODE_SINGLE_ORIGIN_DEV: "1",
    VITE_DEV_SERVER_URL: `http://127.0.0.1:${webPort}`,
    T3CODE_NO_BROWSER: "1",
    COX_TELEMETRY_ENABLED: "false",
    T3CODE_TELEMETRY_ENABLED: "false",
  };
  for (const key of Object.keys(childEnv)) {
    if (
      /CLERK|RELAY|HOSTED_APP|T3_SERVICE_LAUNCHER|T3_BOOT_SERVICE|T3CODE_DEV_AUTH_TOKEN/.test(key)
    ) {
      delete childEnv[key];
    }
  }
  delete childEnv.VITE_HTTP_URL;
  delete childEnv.VITE_WS_URL;
  return { mode: mode as DevMode, serverPort, webPort, root, env: childEnv };
}

export const assertLocalPortAvailable = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", (cause) =>
      reject(
        new Error(
          `Port ${port} is unavailable. Choose another Cox port; do not stop unrelated services.`,
          { cause },
        ),
      ),
    );
    server.listen(port, "127.0.0.1", () =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

export async function resolveDevPorts(config: ReturnType<typeof createDevConfig>) {
  const denied = (error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined;
    return (
      cause instanceof Error &&
      "code" in cause &&
      (cause.code === "EACCES" || cause.code === "EPERM")
    );
  };
  const choose = async (initial: number, other: number, explicit: boolean) => {
    for (let port = initial; port <= 65535; port++) {
      if (port === other) continue;
      try {
        await assertLocalPortAvailable(port);
        return port;
      } catch (error) {
        if (explicit || !denied(error)) throw error;
        try {
          await assertLocalPortAvailable(0);
        } catch {
          throw error;
        }
      }
    }
    throw new Error(`No usable Cox port from ${initial} through 65535.`);
  };
  const serverPort =
    config.mode === "dev:web"
      ? config.serverPort
      : await choose(config.serverPort, config.webPort, config.env.COX_SERVER_PORT !== undefined);
  const webPort =
    config.mode === "dev:server"
      ? config.webPort
      : await choose(config.webPort, serverPort, config.env.COX_WEB_PORT !== undefined);
  if (serverPort === config.serverPort && webPort === config.webPort) return config;
  return createDevConfig(
    config.mode,
    {
      ...config.env,
      COX_SERVER_PORT: String(serverPort),
      COX_WEB_PORT: String(webPort),
    },
    config.root,
  );
}

function watchServerSources(
  root: string,
  onChange: (path: string, event: NodeFS.WatchEventType) => void,
  onError: (error: Error) => void,
) {
  const packages = NodePath.join(root, "packages");
  const packageDirs = [NodePath.join(root, "apps/server")];
  if (NodeFS.existsSync(packages)) {
    for (const entry of NodeFS.readdirSync(packages, { withFileTypes: true })) {
      if (entry.isDirectory()) packageDirs.push(NodePath.join(packages, entry.name));
    }
  }
  const close: Array<() => void> = [];
  const watch = (directory: string, recursive: boolean, listener: NodeFS.WatchListener<string>) => {
    try {
      const watcher = NodeFS.watch(directory, { recursive }, listener);
      watcher.on("error", onError);
      return watcher;
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return;
      throw cause;
    }
  };
  try {
    for (const directory of packageDirs) {
      const src = NodePath.join(directory, "src");
      const watchSrc = () =>
        watch(src, true, (event, name) => {
          if (name !== null) onChange(NodePath.join(src, name), event);
        });
      let sourceWatcher = watchSrc();
      close.push(() => sourceWatcher?.close());
      const parent = watch(directory, false, (event, name) => {
        if (name === "package.json") onChange(NodePath.join(directory, name), event);
        if (event !== "rename" || name !== "src") return;
        try {
          sourceWatcher?.close();
          sourceWatcher = watchSrc();
          onChange(src, event);
        } catch (cause) {
          onError(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });
      close.push(() => parent?.close());
    }
  } catch (error) {
    for (const stop of close) stop();
    throw error;
  }
  return () => {
    for (const stop of close) stop();
  };
}

export async function runDev(initial: ReturnType<typeof createDevConfig>): Promise<number> {
  const config = await resolveDevPorts(initial);
  const releaseLock =
    config.mode === "dev:web"
      ? undefined
      : acquireDevRunnerLock(
          NodePath.join(config.env.COX_HOME!, "userdata"),
          `pid ${process.pid}, ${config.mode}, server port ${config.serverPort}, web port ${config.webPort}`,
        );
  const children = new Set<ChildProcess>();
  const closed = new Set<Promise<void>>();
  const terminate = (child: ChildProcess) => {
    if (child.pid === undefined) return;
    try {
      if (process.platform === "win32") child.kill("SIGTERM");
      else process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
        console.error(error);
      }
    }
  };
  let stop: ((exitCode: number) => void) | undefined;
  const result = new Promise<number>((resolve) => {
    stop = resolve;
  });
  let stopping = false;
  const shutdown = (exitCode: number) => {
    if (stopping) return;
    stopping = true;
    for (const child of children) terminate(child);
    stop?.(exitCode);
  };
  const onInterrupt = () => shutdown(130);
  const onTerminate = () => shutdown(143);
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  const start = (
    command: string,
    args: string[],
    directory: string,
    onClose: (code: number | null, signal: NodeJS.Signals | null) => void = (code, signal) =>
      shutdown(code ?? (signal ? 1 : 0)),
  ) => {
    const child = spawn(command, args, {
      cwd: NodePath.join(config.root, directory),
      env: config.env,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    children.add(child);
    const completion = new Promise<void>((resolve) => child.once("close", () => resolve()));
    closed.add(completion);
    child.once("error", handleWatchError);
    child.once("close", (code, signal) => {
      children.delete(child);
      closed.delete(completion);
      if (!stopping) onClose(code, signal);
    });
    return child;
  };
  const handleWatchError = (error: Error) => {
    console.error(error.message);
    shutdown(1);
  };
  let closeWatcher: (() => void) | undefined;
  let restartWait: AbortController | undefined;
  console.log(
    `[cox] Web http://127.0.0.1:${config.webPort} · API http://127.0.0.1:${config.serverPort}`,
  );
  console.log(`[cox] Isolated development state: ${config.env.COX_HOME}`);
  try {
    if (config.mode !== "dev:web") {
      let server: ChildProcess | undefined;
      let restartPending = false;
      let startedAt = 0;
      const startServer = () => {
        startedAt = performance.timeOrigin + performance.now();
        restartPending = false;
        server = start(
          process.execPath,
          [
            "src/bin.ts",
            "--host",
            "127.0.0.1",
            "--port",
            String(config.serverPort),
            "--home-dir",
            config.env.COX_HOME!,
            "--no-browser",
          ],
          "apps/server",
          () => {
            server = undefined;
            if (restartPending) startServer();
          },
        );
      };
      const changedPaths = new Map<string, NodeFS.WatchEventType>();
      closeWatcher = watchServerSources(
        config.root,
        (file, event) => {
          if (changedPaths.get(file) !== "rename") changedPaths.set(file, event);
          if (restartWait !== undefined) return;
          const wait = new AbortController();
          restartWait = wait;
          void scheduler
            .wait(150, { signal: wait.signal })
            .then(() => {
              if (wait.signal.aborted) return;
              restartWait = undefined;
              const [changed] =
                [...changedPaths].find(([file, event]) => {
                  try {
                    const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
                    if (stat?.isDirectory()) return event === "rename";
                    return !stat || Math.max(stat.mtimeMs, stat.ctimeMs) >= startedAt;
                  } catch {
                    return true;
                  }
                }) ?? [];
              changedPaths.clear();
              if (!changed || stopping || restartPending) return;
              console.log(
                `[cox] Restarting development server after ${NodePath.relative(config.root, changed)} changed.`,
              );
              if (server) {
                restartPending = true;
                terminate(server);
              } else {
                startServer();
              }
            })
            .catch((error: unknown) => {
              if (!wait.signal.aborted) {
                handleWatchError(error instanceof Error ? error : new Error(String(error)));
              }
            });
        },
        handleWatchError,
      );
      startServer();
    }
    if (config.mode !== "dev:server") {
      start(
        process.platform === "win32" ? "pnpm.cmd" : "pnpm",
        [
          "exec",
          "vp",
          "dev",
          "--host",
          "127.0.0.1",
          "--port",
          String(config.webPort),
          "--strictPort",
        ],
        "apps/web",
      );
    }
    return await result;
  } finally {
    closeWatcher?.();
    restartWait?.abort();
    await Promise.all(closed);
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onTerminate);
    releaseLock?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3)
    throw new Error("Use COX_SERVER_PORT and COX_WEB_PORT to configure ports.");
  process.exitCode = await runDev(createDevConfig(process.argv[2], loadRepoEnv()));
}
