// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixtures own child process lifecycle for the omp CLI.
import { spawn, type ChildProcess } from "node:child_process";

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
  const child = spawn(launcher, ["--version"], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = closedOf(child);
  const settled = closed.then(
    () => ({ kind: "closed" as const }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  let output = "";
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
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? "";
}

export function startOmpRpc(
  launcher: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): OmpRpcProcess {
  const child = spawn(launcher, args, {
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
            `omp exited before agent_end (code ${info.code}, signal ${info.signal}): ${stderr.slice(0, 800)}`,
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
