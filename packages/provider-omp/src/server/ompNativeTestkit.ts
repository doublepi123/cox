// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixtures own child process lifecycle for the omp CLI.
import { spawn, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { delimiter, dirname, join, win32 } from "node:path";

const npmLauncher = process.env.COX_OMP_NPM_TEST_LAUNCHER;
const standalone = process.env.COX_OMP_STANDALONE_TEST_LAUNCHER;
export const nativeOmpLauncher = npmLauncher || standalone;
if (npmLauncher && standalone) throw new Error("Configure only one native OMP launcher");
if (npmLauncher && !process.env.COX_OMP_BUN_PATH) throw new Error("The npm launcher needs Bun");
if (process.env.COX_OMP_NATIVE_EXPECTED_VERSION && !nativeOmpLauncher) {
  throw new Error("Native OMP version requested without a launcher");
}

export const nativeFixtureDirectory = Effect.fnUntraced(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.acquireRelease(fs.makeTempDirectory({ prefix }), (directory) =>
    Effect.promise(() => rm(directory, { recursive: true, force: true, maxRetries: 10 })),
  );
});

export function ompNativeEnvironment(home: string, agent: string): NodeJS.ProcessEnv {
  const bun = npmLauncher && process.env.COX_OMP_BUN_PATH;
  const path = process.env.PATH ?? process.env.Path ?? "";
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    PATH: bun ? `${dirname(bun)}${delimiter}${path}` : path,
    PI_CODING_AGENT_DIR: agent,
    OMP_DAEMON_IDLE_GRACE_MS: "250",
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: join(home, "cache"),
    BUN_INSTALL_CACHE_DIR: join(home, "bun-install"),
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(home, "bun-cache"),
    NODE_COMPILE_CACHE: join(home, "node-cache"),
    CI: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
  };
  for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "ProgramFiles"]) {
    const value = process.env[key] ?? process.env[key.toUpperCase()];
    if (value) env[key] = value;
  }
  return env;
}

export function ompRawCommand(launcher: string, args: ReadonlyArray<string>, bun?: string) {
  if (!launcher.toLowerCase().endsWith(".cmd")) return { command: launcher, args };
  if (!bun) throw new Error("Windows npm launcher requires Bun");
  const entry = win32.join(win32.dirname(launcher), "..", "@oh-my-pi/pi-coding-agent/dist/cli.js");
  return { command: bun, args: [entry, ...args] };
}

export interface OmpRpcProcess {
  readonly child: ChildProcess;
  readonly prompt: (message: string) => void;
  readonly waitForAgentEnd: (timeoutMs: number) => Promise<void>;
  readonly stop: () => Promise<void>;
}

interface OmpClosed {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

function closedOf(child: ChildProcess): Promise<OmpClosed> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

async function stopOwnedChild(
  child: ChildProcess,
  closed: Promise<OmpClosed>,
  graceMs = 5_000,
): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), graceMs);
  });
  const outcome = await Promise.race([
    closed.then(
      () => "closed" as const,
      () => "closed" as const,
    ),
    timeout,
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (outcome === "timeout") {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed.then(
      () => undefined,
      () => undefined,
    );
  }
}

export function assertExpectedOmpVersion(version: string): void {
  const expected = process.env.COX_OMP_NATIVE_EXPECTED_VERSION?.trim();
  if (!expected) return;
  if (version !== expected.replace(/^v/, "")) {
    throw new Error(`omp launcher reported ${version}, expected ${expected}`);
  }
}

export async function probeOmpVersion(
  launcher: string,
  environment: NodeJS.ProcessEnv,
  timeoutMs = 10_000,
): Promise<string> {
  const raw = ompRawCommand(launcher, ["--version"], process.env.COX_OMP_BUN_PATH);
  const child = spawn(raw.command, raw.args, {
    cwd: environment.HOME,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = closedOf(child);
  const settled = closed.then(
    (info) => ({ kind: "closed" as const, info }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  let output = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  const outcome = await Promise.race([settled, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (outcome.kind === "timeout") {
    await stopOwnedChild(child, closed);
    throw new Error(`omp --version timed out after ${timeoutMs} ms`);
  }
  if (outcome.kind === "error") {
    await stopOwnedChild(child, closed);
    throw outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
  }
  const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
  if (outcome.info.code !== 0 || !version) {
    throw new Error(`omp --version failed (code ${outcome.info.code}): ${stderr.slice(0, 800)}`);
  }
  assertExpectedOmpVersion(version);
  return version;
}

export function startOmpRpc(
  launcher: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): OmpRpcProcess {
  const raw = ompRawCommand(launcher, args, process.env.COX_OMP_BUN_PATH);
  const child = spawn(raw.command, raw.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = closedOf(child);
  let stdout = "";
  let stderr = "";
  let agentEnded = false;
  const ended = Promise.withResolvers<void>();
  ended.promise.catch(() => undefined);
  closed.then(
    (info) => {
      if (!agentEnded) {
        ended.reject(
          new Error(
            `omp exited before agent_end (code ${info.code}, signal ${info.signal}): ${stderr.slice(-2400)}`,
          ),
        );
      }
    },
    (error: unknown) => {
      ended.reject(error instanceof Error ? error : new Error(String(error)));
    },
  );
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    if (!agentEnded && stdout.includes('"type":"agent_end"')) {
      agentEnded = true;
      ended.resolve();
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return {
    child,
    prompt: (message) => {
      child.stdin?.write(`${JSON.stringify({ type: "prompt", message })}\n`);
    },
    waitForAgentEnd: async (timeoutMs) => {
      if (agentEnded) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `timed out after ${timeoutMs} ms waiting for agent_end: ${stderr.slice(0, 800)}`,
              ),
            ),
          timeoutMs,
        );
      });
      try {
        await Promise.race([ended.promise, timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    stop: () => stopOwnedChild(child, closed),
  };
}
