import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { BackendProcess, type BackendOptions } from "./backend.ts";

const fixture = `
import { createServer } from 'node:http';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const home = process.argv[process.argv.indexOf('--home-dir') + 1];
const mode = process.env.FIXTURE_MODE;
const record = (name, value) => {
  writeFileSync(join(home, name + '.tmp'), JSON.stringify(value));
  renameSync(join(home, name + '.tmp'), join(home, name));
};
if (mode === 'computer-ipc' || mode === 'browser-link') process.on('message', message => {
  if (message?.type === 'cox:computer-reply') record('computer-reply', message);
  if (message?.type === 'cox:computer-availability') record('computer-availability', message);
});
if (mode === 'computer-cancel') {
  const replies = [];
  process.on('message', message => {
    if (message?.type !== 'cox:computer-reply') return;
    replies.push(message);
    record('computer-replies', replies);
  });
}
writeFileSync(join(home, 'parent-flag'), String(process.env.COX_DESKTOP_PARENT_PID));
if (mode === 'exit') process.exit(7);
const password = process.env.COX_AUTH_PASSWORD;
const portIndex = process.argv.indexOf('--port');
const port = portIndex === -1 ? 0 : Number(process.argv[portIndex + 1]);
record('network', {
  args: process.argv.slice(2),
  hasPassword: Boolean(password),
  hasLegacyPassword: Boolean(process.env.T3CODE_AUTH_PASSWORD),
  hasPort: Boolean(process.env.T3CODE_PORT),
});
const server = createServer((request, response) => {
  if (request.url === '/crash') { response.end('stopping'); setImmediate(() => process.exit(9)); return; }
  response.setHeader('content-type', 'application/json');
  const loginMode = password && mode !== 'ignore-password' ? 'password' : 'local';
  response.end(JSON.stringify({ authenticated: false, auth: { loginMode } }));
});
process.on('SIGINT', () => {
  if (mode === 'stubborn') return;
  writeFileSync(join(home, 'stopped'), 'graceful');
  server.close(() => process.exit(0));
});
server.listen(mode === 'ignore-port' ? 0 : port, '127.0.0.1', async () => {
  const origin = 'http://127.0.0.1:' + server.address().port;
  mkdirSync(join(home, 'userdata'), { recursive: true });
  const publish = async (pid = process.pid, reportedOrigin = origin) => {
    const target = join(home, 'userdata', 'server-runtime.json');
    const staged = target + '.tmp';
    writeFileSync(staged, mode === 'malformed-state' ? '{' : JSON.stringify({ pid, origin: reportedOrigin }));
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(staged, target);
        return;
      } catch (error) {
        if (process.platform !== 'win32' || attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        await delay(17);
      }
    }
  };
  if (['stale-state', 'wrong-owner'].includes(mode)) await publish(1);
  else if (mode === 'wrong-origin') await publish(process.pid, origin.replace('127.0.0.1', '127.0.0.2'));
  else if (!['late-state', 'late-wrong-owner', 'missing-state'].includes(mode)) await publish();
  const request = (id) => ({ type: 'cox:computer-request', id, threadId: 'thread', threadTitle: 'Title', environmentId: 'env', agent: 'Agent', action: { kind: 'status' } });
  if (mode === 'computer-ipc') setTimeout(() => process.send?.(request('req')), 50);
  if (mode === 'browser-link') {
    process.send?.({ type: 'cox:computer-thread', threadId: 'thread', state: 'waiting-user' });
    process.send?.({
      ...request('browser'),
      action: { kind: 'browserLink', operation: { operation: 'status' } },
    });
  }
  if (mode === 'computer-cancel') {
    const onProbe = (message) => {
      if (message?.type !== 'cox:computer-reply' || message.id !== 'probe') return;
      process.off('message', onProbe);
      process.send?.({ type: 'cox:computer-cancel', id: 'req', threadId: 'thread' });
      process.send?.(request('after'));
    };
    process.on('message', onProbe);
    process.send?.(request('req'));
    process.send?.({ type: 'cox:computer-cancel', id: 'other', threadId: 'thread' });
    process.send?.({ type: 'cox:computer-cancel', id: 'req', threadId: 'other' });
    process.send?.(request('probe'));
  }
  if (mode === 'computer-pending') setTimeout(() => process.send?.(request('req')), 50);
  if (mode === 'timeout') { console.log('FIXTURE_WAITING'); return; }
  const announce = () => {
    process.stdout.write('Local UR');
    process.stdout.write('L: ' + origin + '\\n');
    if (mode === 'late-state') setTimeout(publish, 100);
    if (mode === 'late-wrong-owner') setTimeout(() => publish(1), 100);
    if (mode === 'stale-state') setTimeout(publish, 300);
  };
  if (mode === 'migrating') {
    process.stdout.write('Running database migra');
    process.stdout.write('tions\\n');
    process.stdout.write('Upgrading database (1 of ');
    process.stdout.write('2)\\nUpgrading database (2 of 2)\\n');
    setTimeout(() => {
      console.log('Migrations ran successfully');
      announce();
    }, 400);
  } else announce();
});
`;
const cleanups: Array<() => Promise<unknown>> = [];
const preload = join(import.meta.dirname, "backend-parent.ts");

async function waitForJson<T>(path: string, ready: (value: T) => boolean): Promise<T> {
  return vi.waitFor(
    async () => {
      const value = JSON.parse(await readFile(path, "utf8")) as T;
      if (!ready(value)) throw new Error(`Waiting for ${path}.`);
      return value;
    },
    { timeout: 5_000, interval: 20 },
  );
}

async function createBackend(
  mode = "normal",
  options?: Pick<
    BackendOptions,
    | "network"
    | "onComputerRequest"
    | "onComputerThread"
    | "startupTimeoutMs"
    | "onMigrationProgress"
  >,
) {
  const home = await mkdtemp(join(tmpdir(), "cox-desktop-test-"));
  cleanups.unshift(() => rm(home, { recursive: true, force: true }));
  const entry = join(home, "fixture.mjs");
  await writeFile(entry, fixture);
  const onLog = vi.fn();
  const onUnexpectedExit = vi.fn();
  const backend = new BackendProcess({
    nodePath: process.execPath,
    entryPath: entry,
    preloadPath: preload,
    homeDirectory: home,
    cwd: home,
    environment: {
      ...process.env,
      FIXTURE_MODE: mode,
      COX_AUTH_PASSWORD: "inherited",
      T3CODE_AUTH_PASSWORD: "legacy",
      T3CODE_PORT: "12345",
    },
    ...options,
    computerAvailability: () => ({ enabled: true, ready: false, missing: ["input"] }),
    onLog,
    onUnexpectedExit,
    stopTimeoutMs: 100,
  });
  cleanups.unshift(() => backend.stop());
  return { backend, home, entry, onLog, onUnexpectedExit };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("desktop backend supervisor", () => {
  it("waits for its own backend, checks auth and stops gracefully", async () => {
    const { backend, home, onUnexpectedExit } = await createBackend();
    const origin = await backend.start();
    expect(JSON.parse(await readFile(join(home, "network"), "utf8"))).toEqual({
      args: ["--home-dir", home, "--host", "127.0.0.1", "--no-browser"],
      hasPassword: false,
      hasLegacyPassword: false,
      hasPort: false,
    });
    expect(await readFile(join(home, "parent-flag"), "utf8")).toBe("undefined");
    expect(JSON.parse(await readFile(join(home, "backend-owner.json"), "utf8")).pid).toBeTypeOf(
      "number",
    );
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${origin}/api/auth/session`)).status).toBe(200);
    await backend.stop();
    await backend.stop();
    expect(await readFile(join(home, "stopped"), "utf8")).toBe("graceful");
    await expect(readFile(join(home, "backend-owner.json"), "utf8")).rejects.toThrow();
    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });

  it("passes a fixed port and wildcard host but keeps the password out of arguments", async () => {
    const existing = await createBackend();
    const origin = await existing.backend.start();
    const port = Number(new URL(origin).port);
    await existing.backend.stop();
    const { backend, home } = await createBackend("normal", {
      network: { host: "0.0.0.0", port, password: randomUUID() },
    });
    await expect(backend.start()).resolves.toBe(origin);
    expect(JSON.parse(await readFile(join(home, "network"), "utf8"))).toEqual({
      args: ["--home-dir", home, "--host", "0.0.0.0", "--port", String(port), "--no-browser"],
      hasPassword: true,
      hasLegacyPassword: false,
      hasPort: false,
    });
  });

  it("rejects a wildcard bind without an explicit password", async () => {
    const { backend } = await createBackend("normal", {
      network: { host: "0.0.0.0", port: null, password: null },
    });
    await expect(backend.start()).rejects.toThrow("requires a password");
  });

  it("rejects local login when a password was configured", async () => {
    const { backend } = await createBackend("ignore-password", {
      network: { host: "127.0.0.1", port: null, password: randomUUID() },
    });
    await expect(backend.start()).rejects.toThrow("password authentication");
  });

  it("rejects an unexpected port before probing the server", async () => {
    const { backend } = await createBackend("ignore-port", {
      network: { host: "127.0.0.1", port: 1, password: null },
    });
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      await expect(backend.start()).rejects.toThrow("configured port 1");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("identifies an occupied port without attaching to the existing backend", async () => {
    const existing = await createBackend();
    const origin = await existing.backend.start();
    const port = Number(new URL(origin).port);
    const { backend } = await createBackend("normal", {
      network: { host: "127.0.0.1", port, password: null },
    });
    await expect(backend.start()).rejects.toThrow(`Port ${port} is already in use`);
    expect((await fetch(`${origin}/api/auth/session`)).status).toBe(200);
  });

  it("keeps computer IPC and Browser Link active on a password-protected wildcard bind", async () => {
    const onComputerThread = vi.fn();
    const { backend, home } = await createBackend("browser-link", {
      network: { host: "0.0.0.0", port: null, password: randomUUID() },
      onComputerThread,
      onComputerRequest: async (request) => ({
        type: "cox:computer-reply",
        id: request.id,
        ok: true,
        result: request.action,
      }),
    });
    await backend.start();
    const reply = await waitForJson(join(home, "computer-reply"), () => true);
    expect(reply).toMatchObject({
      id: "browser",
      ok: true,
      result: { kind: "browserLink", operation: { operation: "status" } },
    });
    expect(onComputerThread).toHaveBeenCalledWith({
      type: "cox:computer-thread",
      threadId: "thread",
      state: "waiting-user",
    });
    const path = join(home, "computer-availability");
    expect(await waitForJson(path, () => true)).toMatchObject({ enabled: true, ready: false });
    backend.publishComputerAvailability({
      enabled: true,
      ready: true,
      missing: [],
      browserLink: true,
    });
    await waitForJson<{ browserLink?: boolean }>(path, (state) => state.browserLink === true);
  });

  it("round-trips computer requests and publishes availability through IPC", async () => {
    const { backend, home } = await createBackend("computer-ipc", {
      onComputerRequest: async (request, signal) => ({
        type: "cox:computer-reply",
        id: request.id,
        ok: true,
        result: { threadId: request.threadId, aborted: signal.aborted },
      }),
    });
    const observed = new Set<string>();
    const received = Promise.withResolvers<void>();
    const watcher = watch(home, (_event, filename) => {
      const name = String(filename);
      if (name === "computer-reply" || name === "computer-availability") observed.add(name);
      if (observed.size === 2) received.resolve();
    });
    watcher.on("error", received.reject);
    try {
      await backend.start();
      await received.promise;
    } finally {
      watcher.close();
    }
    const reply = JSON.parse(await readFile(join(home, "computer-reply"), "utf8")) as {
      id: string;
      result: { threadId: string; aborted: boolean };
    };
    const availability = JSON.parse(
      await readFile(join(home, "computer-availability"), "utf8"),
    ) as { enabled: boolean; ready: boolean; missing: string[] };
    expect(reply).toEqual({
      type: "cox:computer-reply",
      id: "req",
      ok: true,
      result: { threadId: "thread", aborted: false },
    });
    expect(availability).toMatchObject({ enabled: true, ready: false, missing: ["input"] });
  });

  it("cancels only a matching request id and thread, and suppresses late replies", async () => {
    let requestSignal: AbortSignal | undefined;
    let probeSawAborted: boolean | undefined;
    const { backend, home } = await createBackend("computer-cancel", {
      onComputerRequest: async (request, signal) => {
        if (request.id === "req") {
          requestSignal = signal;
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            type: "cox:computer-reply",
            id: request.id,
            ok: true,
            result: "late",
          };
        }
        if (request.id === "probe") {
          probeSawAborted = requestSignal?.aborted;
          return { type: "cox:computer-reply", id: request.id, ok: true, result: "probe" };
        }
        return { type: "cox:computer-reply", id: request.id, ok: true, result: "after" };
      },
    });
    await backend.start();
    const replies = await waitForJson<Array<{ id: string }>>(
      join(home, "computer-replies"),
      (value) => value.length === 2 && value.some((reply) => reply.id === "after"),
    );
    expect(replies.map((reply) => reply.id)).toEqual(["probe", "after"]);
    expect(probeSawAborted).toBe(false);
    expect(requestSignal?.aborted).toBe(true);
  });

  it("aborts pending computer requests when the backend stops or exits", async () => {
    const pending = Promise.withResolvers<AbortSignal>();
    const { backend } = await createBackend("computer-pending", {
      onComputerRequest: async (request, signal) => {
        pending.resolve(signal);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { type: "cox:computer-reply", id: request.id, ok: true, result: "late" };
      },
    });
    await backend.start();
    const signal = await pending.promise;
    expect(signal.aborted).toBe(false);
    await backend.stop();
    expect(signal.aborted).toBe(true);

    const exited = Promise.withResolvers<AbortSignal>();
    const exitBackend = await createBackend("computer-pending", {
      onComputerRequest: async (request, signal) => {
        exited.resolve(signal);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { type: "cox:computer-reply", id: request.id, ok: true, result: "late" };
      },
    });
    const origin = await exitBackend.backend.start();
    const exitSignal = await exited.promise;
    expect(exitSignal.aborted).toBe(false);
    await fetch(`${origin}/crash`);
    await vi.waitFor(() => expect(exitSignal.aborted).toBe(true));
  });

  it("answers a computer request whose handler fails instead of leaving the server waiting", async () => {
    const { backend, home, onLog } = await createBackend("computer-ipc", {
      onComputerRequest: async () => {
        throw new Error("desktop host broke");
      },
    });
    const received = Promise.withResolvers<void>();
    const watcher = watch(home, (_event, filename) => {
      if (String(filename) === "computer-reply") received.resolve();
    });
    watcher.on("error", received.reject);
    try {
      await backend.start();
      await received.promise;
    } finally {
      watcher.close();
    }
    const reply = JSON.parse(await readFile(join(home, "computer-reply"), "utf8")) as unknown;
    expect(reply).toMatchObject({
      type: "cox:computer-reply",
      id: "req",
      ok: false,
      error: { code: "engine", message: expect.stringContaining("desktop host broke") },
    });
    expect(onLog).toHaveBeenCalledWith(expect.stringContaining("desktop host broke"));
  });

  it("reports early startup failures without attaching to another service", async () => {
    const { backend, onUnexpectedExit } = await createBackend("exit");
    await expect(backend.start()).rejects.toThrow("code 7");
    expect(onUnexpectedExit).not.toHaveBeenCalled();
  });

  it("waits for its runtime descriptor after the address is logged", async () => {
    const { backend, home } = await createBackend("late-state");
    const origin = await backend.start();
    const state = JSON.parse(
      await readFile(join(home, "userdata", "server-runtime.json"), "utf8"),
    ) as { origin: string };
    expect(state.origin).toBe(origin);
    expect((await fetch(`${origin}/api/auth/session`)).status).toBe(200);
  });

  it("replaces a stale runtime descriptor before checking backend readiness", async () => {
    const { backend, home } = await createBackend("stale-state");
    const origin = await backend.start();
    const state: unknown = JSON.parse(
      await readFile(join(home, "userdata", "server-runtime.json"), "utf8"),
    );
    expect(state).toMatchObject({ origin });
    expect(state).not.toMatchObject({ pid: 1 });
    expect((await fetch(`${origin}/api/auth/session`)).status).toBe(200);
  });

  it.each(["wrong-owner", "wrong-origin", "late-wrong-owner"])(
    "times out without probing a mismatched runtime descriptor (%s)",
    async (mode) => {
      const { backend } = await createBackend(mode, { startupTimeoutMs: 1_500 });
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        await expect(backend.start()).rejects.toThrow("did not become ready within 1.5 seconds");
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it("does not retry a malformed runtime descriptor", async () => {
    const { backend } = await createBackend("malformed-state");
    await expect(backend.start()).rejects.toBeInstanceOf(SyntaxError);
  });

  it("bounds and cancels waiting for a missing runtime descriptor", async () => {
    const { backend, onLog } = await createBackend("missing-state");
    const waiting = Promise.withResolvers<void>();
    let output = "";
    onLog.mockImplementation((message: string) => {
      output += message;
      if (output.includes("Local URL:")) waiting.resolve();
    });
    vi.useFakeTimers();
    const startup = backend.start();
    const failure = expect(startup).rejects.toThrow("did not become ready");
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(180_000);
    await failure;
    vi.useRealTimers();
  });

  it("waits past the startup timeout during an announced database migration", async () => {
    const { backend, onLog } = await createBackend("migrating");
    const waiting = Promise.withResolvers<void>();
    let output = "";
    onLog.mockImplementation((message: string) => {
      output += message;
      if (output.includes("Running database migrations")) waiting.resolve();
    });
    vi.useFakeTimers();
    const startup = backend.start();
    const ready = expect(startup).resolves.toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(180_000);
    await ready;
  });

  it("bounds startup waiting and cleans up the started process", async () => {
    const { backend, onLog } = await createBackend("timeout");
    const waiting = Promise.withResolvers<void>();
    onLog.mockImplementation((message: string) => {
      if (message.includes("FIXTURE_WAITING")) waiting.resolve();
    });
    vi.useFakeTimers();
    const startup = backend.start();
    const failure = expect(startup).rejects.toThrow("did not become ready within 180 seconds");
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(180_000);
    await failure;
    vi.useRealTimers();
  });

  it("publishes the latest complete migration step and clears it after the upgrade", async () => {
    const onMigrationProgress = vi.fn();
    const { backend } = await createBackend("migrating", { onMigrationProgress });
    await backend.start();
    expect(onMigrationProgress).toHaveBeenCalledWith({ current: 2, total: 2 });
    expect(onMigrationProgress).toHaveBeenLastCalledWith(null);
  });

  it("terminates only its own process tree when graceful shutdown fails", async () => {
    const independent = await createBackend();
    const independentOrigin = await independent.backend.start();
    const { backend, home, onUnexpectedExit } = await createBackend("stubborn");
    await backend.start();
    await backend.stop();
    await expect(readFile(join(home, "stopped"))).rejects.toThrow();
    expect(onUnexpectedExit).not.toHaveBeenCalled();
    expect((await fetch(`${independentOrigin}/api/auth/session`)).status).toBe(200);
  });

  it.runIf(process.platform === "darwin")(
    "waits for a reaped owned group after a macOS EPERM race",
    async () => {
      const { backend, home, onUnexpectedExit } = await createBackend("stubborn");
      await backend.start();
      const owner = JSON.parse(await readFile(join(home, "backend-owner.json"), "utf8")) as {
        pid: number;
      };
      const killProcess = process.kill.bind(process);
      const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
        if (target === -owner.pid && signal === "SIGKILL") {
          killProcess(target, signal);
          throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
        }
        return killProcess(target, signal);
      });
      try {
        await backend.stop();
        expect(() => killProcess(-owner.pid, 0)).toThrow();
        expect(onUnexpectedExit).not.toHaveBeenCalled();
      } finally {
        kill.mockRestore();
      }
    },
  );

  it("reports a backend crash after startup", async () => {
    const { backend, onUnexpectedExit } = await createBackend();
    const notice = Promise.withResolvers<string>();
    onUnexpectedExit.mockImplementation(notice.resolve);
    const origin = await backend.start();
    await fetch(`${origin}/crash`);
    expect(await notice.promise).toContain("code 9");
  });

  it("does not start a new process after it has been stopped", async () => {
    const { backend } = await createBackend();
    await backend.stop();
    expect(() => backend.start()).toThrow("already been stopped");
  });

  it("cleans up when the desktop IPC connection disappears", async () => {
    const { home, entry } = await createBackend();
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(preload).href, entry, "--home-dir", home],
      {
        env: { ...process.env, COX_DESKTOP_PARENT_PID: String(process.pid) },
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    const exited = once(child, "exit");
    child.on("message", (message: unknown) => {
      if (message === "cox:backend-ready-to-start") child.send("cox:backend-start");
    });
    cleanups.unshift(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    });
    await once(child.stdout!, "data");
    child.disconnect();
    await exited;
    expect(await readFile(join(home, "stopped"), "utf8")).toBe("graceful");
  });

  it.runIf(process.platform !== "win32").each([
    { mode: "normal", freeze: true, exit: [0, null] },
    { mode: "stubborn", freeze: false, exit: [null, "SIGKILL"] },
  ])("stops the $mode backend after the launcher dies", async ({ mode, freeze, exit }) => {
    const { home, entry } = await createBackend(mode);
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(preload).href, entry, "--home-dir", home],
      {
        env: {
          ...process.env,
          COX_DESKTOP_PARENT_PID: String(process.pid),
          COX_DESKTOP_RECOVERY_PIPE: "1",
          FIXTURE_MODE: mode,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe", "ipc", "pipe"],
      },
    );
    const exited = once(child, "exit");
    cleanups.unshift(async () => {
      if (child.exitCode === null && child.signalCode === null && child.pid)
        process.kill(-child.pid, "SIGKILL");
      await exited;
    });
    child.on("message", (message: unknown) => {
      if (message === "cox:backend-ready-to-start") child.send("cox:backend-start");
    });
    await once(child.stdout!, "data");
    if (freeze) child.kill("SIGSTOP");
    child.disconnect();
    child.stdio[4]?.destroy();
    expect(await exited).toEqual(exit);
    if (freeze) expect(await readFile(join(home, "stopped"), "utf8")).toBe("graceful");
  });

  it("never loads backend code if the desktop disconnected before preload completed", async () => {
    const { home, entry } = await createBackend();
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(preload).href, entry, "--home-dir", home],
      {
        env: { ...process.env, COX_DESKTOP_PARENT_PID: String(process.pid) },
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    const exited = once(child, "exit");
    cleanups.unshift(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    });
    child.disconnect();
    expect((await exited)[0]).toBe(0);
    await expect(readFile(join(home, "userdata", "server-runtime.json"))).rejects.toThrow();
  });
});
