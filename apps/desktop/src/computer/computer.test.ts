import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DesktopComputerUseState } from "@t3tools/contracts";
import {
  ComputerExecutor,
  permissionState,
  USER_PAUSE_LIMIT_MS,
  WINDOW_SETTLE_MS,
} from "./executor.ts";
import {
  ComputerEngineExitError,
  COMPUTER_ENGINE_RELEASE,
  MAC_COMPUTER_ENGINE_BUILD,
  computerEngineAsset,
  computerStopChord,
  EngineClient,
  engineCachePaths,
  openEngine,
  resolveComputerEngine,
} from "./engine.ts";
import { createComputerOverlayPage } from "./overlay-page.ts";
import { prepareComputerActionReply } from "./reply.ts";
import { createComputerAppApprovals, type ComputerAppDecision } from "./app-approval.ts";

function overlayElement(html: string, id: string) {
  const attribute = html.indexOf(`id="${id}"`);
  if (attribute < 0) return undefined;
  const start = html.lastIndexOf("<", attribute);
  const openEnd = html.indexOf(">", attribute);
  const close = html.indexOf("</", openEnd);
  return {
    tag: html.slice(start, openEnd + 1),
    text: html.slice(openEnd + 1, close < 0 ? undefined : close),
  };
}

function overlayState(html: string) {
  const element = overlayElement(html, "state");
  if (!element) throw new Error("Overlay state element is missing.");
  return {
    state: /data-state="([^"]*)"/.exec(element.tag)?.[1],
    text: element.text,
  };
}

function overlayActionVisible(html: string, action: string) {
  const element = overlayElement(html, `act-${action}`);
  return Boolean(element && /^<button\b/i.test(element.tag) && !/\bhidden\b/.test(element.tag));
}

const directories: string[] = [];
async function fakeEngine(script: string) {
  const directory = await mkdtemp(join(tmpdir(), "cox-computer-engine-"));
  directories.push(directory);
  const source = join(directory, "engine.cjs");
  await writeFile(source, script);
  return new EngineClient(process.execPath, [source]);
}
async function twoWriteEngine() {
  const client = await fakeEngine(`
    const rl = require("node:readline").createInterface({ input: process.stdin });
    const nodes = [
      { ref: "f", title: "First", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
      { ref: "s", title: "Second", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
    ];
    const calls = [], values = [];
    let processStart = 123, heldQuery = null, heldSecond = false;
    const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
    rl.on("line", line => {
      const m = JSON.parse(line);
      if (m.id === undefined) return;
      calls.push(m.method);
      if (m.method === "test.calls") return write(m.id, calls);
      if (m.method === "test.values") return write(m.id, values);
      if (m.method === "test.swap") { processStart = 999; return write(m.id, null); }
      if (m.method === "test.edit") { nodes[1].value = m.params.value; return write(m.id, null); }
      if (m.method === "test.releaseQuery") { const held = heldQuery; heldQuery = null; held?.(); return write(m.id, null); }
      if (m.method === "windows") return write(m.id, [{ id: "w", app: "Fixture", title: "Local form", pid: 10, identity: { processStart } }]);
      if (m.method === "ax.snapshot") return write(m.id, { complete: true, truncated: false, text: "Fixture" });
      if (m.method === "ax.query") {
        if (m.params.query.title === "Second" && !heldSecond) {
          heldSecond = true;
          heldQuery = () => write(m.id, nodes.filter(n => n.title === m.params.query.title));
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.queryHeld" }) + "\\n");
          return;
        }
        return write(m.id, nodes.filter(n => n.title === m.params.query.title));
      }
      if (m.method === "ax.node") return write(m.id, nodes.find(n => n.ref === m.params.ref) ?? null);
      if (m.method === "ax.setValue") {
        values.push(m.params.value);
        const node = nodes.find(n => n.ref === m.params.ref);
        if (node) node.value = m.params.value;
      }
      write(m.id, null);
    });
  `);
  return { client };
}
function engineEvents(client: EngineClient, method: string) {
  let count = 0;
  const waiters = new Set<() => void>();
  client.onNotification((name) => {
    if (name !== method) return;
    count += 1;
    for (const wake of waiters) wake();
    waiters.clear();
  });
  return async (expected: number) => {
    for (;;) {
      if (count >= expected) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      waiters.add(resolve);
      await promise;
    }
  };
}
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const state = (
  permission: "granted" | "denied" | "unknown" = "granted",
): DesktopComputerUseState => ({
  supported: true,
  enabled: true,
  engine: "ready",
  engineMessage: null,
  permissions: { screenRecording: permission, accessibility: permission, input: permission },
  appName: "Cox",
  appPath: null,
  macosVersion: null,
  restartRequired: false,
  stopped: false,
  ready: permission === "granted",
});

describe("desktop computer host", () => {
  it("inspects only an authorized window and never returns a clickable crop frame", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      let processStart = 123;
      let switchAfterCapture = false;
      const methods = [];
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "1", app: "Fixture", title: "Preview", pid: 10, identity: { processStart } }];
        if (m.method === "capture") {
          result = { mimeType: "image/png", width: 200, height: 100, frameId: "only-full", data: "fixture" };
          if (switchAfterCapture) processStart++;
        }
        if (m.method === "test.swap") switchAfterCapture = true;
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let allow = false;
    const cropped: string[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => {
        throw new Error("Zoom must not request foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async () => allow,
      cropWindowImage: (image, region) => {
        expect(image.frameId).toEqual("only-full");
        expect(region).toEqual({ x: 30, y: 20, width: 60, height: 40 });
        cropped.push("crop");
        return "fixture-crop";
      },
    });
    const run = (x = 30) =>
      executor.execute({
        threadId: "t",
        threadTitle: "Test",
        agent: "Agent",
        action: { kind: "zoom", windowId: "1", region: { x, y: 20, width: 60, height: 40 } },
      });
    try {
      await expect(run()).rejects.toMatchObject({ code: "declined" });
      expect(await client.request("test.methods")).not.toContain("capture");
      allow = true;
      await expect(run(150)).rejects.toMatchObject({ code: "invalid" });
      const image = prepareComputerActionReply("zoom", await run());
      expect(image).toMatchObject({ image: { frameId: null, width: 60, height: 40 } });
      expect(image.result).not.toHaveProperty("data");
      await client.request("test.swap");
      await expect(run()).rejects.toMatchObject({ code: "stale-ref" });
      expect(cropped).toHaveLength(1);
      const methods = await client.request("test.methods");
      expect(methods).not.toContain("captureRegion");
      expect(methods).not.toContain("raiseWindow");
      expect(methods).not.toContain("control.grant");
    } finally {
      await client.close();
    }
  });
  it.each([
    [true, false],
    [false, false],
    [true, true],
  ])(
    "restores only with fresh proof after Stop (applied=%s, prefix changed=%s)",
    async (applied, prefixChanged) => {
      const identity = { app: "Fixture", title: "Local form", pid: 10, processStart: 123 };
      const client = await fakeEngine(`
        const rl = require("node:readline").createInterface({ input: process.stdin });
        const initial = ${JSON.stringify(identity)};
        const nodes = [
          { ref: "first", title: "First", nativeId: "gateway-name", role: "AXTextField", enabled: true, value: "before" },
          { ref: "other-field", title: "First", nativeId: "unrelated-name", role: "AXTextField", enabled: true, value: "before" },
          { ref: "second", title: "Second", role: "AXTextField", enabled: true, value: "before" },
          { ref: "third", title: "Third", role: "AXTextField", enabled: true, value: "before" },
        ];
        const sent = [];
        let processStart = initial.processStart;
        rl.on("line", line => {
          const m = JSON.parse(line);
          if (m.id === undefined) return;
          let result = null;
          if (m.method === "windows") result = [{ id: "1", ...initial, identity: { processStart } }];
          if (m.method === "ax.snapshot") result = { complete: true, truncated: false, text: "Fixture" };
          if (m.method === "ax.query") result = nodes.filter(n => n.title === m.params.query.title);
          if (m.method === "ax.node") result = nodes.find(n => n.ref === m.params.ref);
          if (m.method === "ax.setValue") {
            sent.push(m.params.ref);
            if (m.params.ref !== "second" || ${applied}) nodes.find(n => n.ref === m.params.ref).value = m.params.value;
            if (m.params.ref === "second")
              process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "stopPath.changed", params: { suspended: true } }) + "\\n");
          }
          if (m.method === "test.sent") result = sent;
          if (m.method === "test.processStart") processStart = m.params.value;
          if (m.method === "test.changePrefix") nodes[0].value = "changed during takeover";
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
        });
      `);
      const approvalReasons: Array<true | undefined> = [];
      const approvals = createComputerAppApprovals(async (target) => {
        approvalReasons.push(target.resumeWorkflow);
        return true;
      });
      const executor = new ComputerExecutor(client, "resume", {
        platform: "darwin",
        state: () => state(),
        confirmForeground: async () => {
          throw new Error("Unexpected foreground");
        },
        showOperation: () => {},
        refreshState: async () => state(),
        authorizeTarget: approvals.authorize,
      });
      client.onNotification((method) => {
        if (method === "stopPath.changed") {
          executor.latchFromEngine();
          approvals.revoke();
        }
      });
      const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"], threadId = "t") =>
        executor.execute({ threadId, threadTitle: "Test", agent: "Agent", action });
      const action = {
        kind: "workflow",
        windowId: "1",
        identity,
        steps: [
          {
            kind: "set_text",
            selector: { title: "First", nativeId: "gateway-name", role: "AXTextField" },
            from: "before",
            value: "private goal",
          },
          { kind: "set_text", title: "Second", from: "before", value: "uncertain private goal" },
          { kind: "set_text", title: "Third", from: "before", value: "later private goal" },
        ],
      } as const;
      try {
        expect(await run(action)).toMatchObject({ status: "blocked", completed: 1 });
        const receipt = (await run({ kind: "workflowStatus" })) as { resume_token: string };
        expect(receipt).toMatchObject({
          completed: 1,
          total: 3,
          steps: [
            { step: 1, kind: "set_text", state: "verified" },
            { step: 2, kind: "set_text", state: "needs_verification" },
            { step: 3, kind: "set_text", state: "pending" },
          ],
        });
        expect(JSON.stringify(receipt)).not.toMatch(/private goal|First|Second|Local form/);
        expect(await run({ kind: "workflowStatus" }, "other")).toBeNull();
        const resume = { ...action, resumeToken: receipt.resume_token };
        await expect(run(resume)).rejects.toMatchObject({ code: "stopped" });
        await executor.resume();
        await expect(run(action)).rejects.toMatchObject({ code: "stale-ref" });
        await expect(run(resume, "other")).rejects.toMatchObject({ code: "stale-ref" });
        await expect(run({ ...resume, delivery: "foreground" })).rejects.toMatchObject({
          code: "stale-ref",
        });
        await expect(
          run({ ...resume, identity: { ...identity, processStart: 456 } }),
        ).rejects.toMatchObject({ code: "stale-ref" });
        await client.request("test.processStart", { value: 456 });
        expect(await run(resume)).toMatchObject({
          status: "blocked",
          failure: { code: "stale-ref" },
        });
        expect(approvalReasons).toEqual([undefined]);
        await client.request("test.processStart", { value: identity.processStart });
        if (prefixChanged) await client.request("test.changePrefix");
        const canResume = applied && !prefixChanged;
        expect(await run(resume)).toMatchObject({
          status: canResume ? "completed" : "blocked",
          completed: canResume ? 3 : 1,
        });
        expect(approvalReasons).toEqual([undefined, true]);
        expect(await client.request("test.sent")).toEqual(
          canResume ? ["first", "second", "third"] : ["first", "second"],
        );
        if (canResume)
          expect(await run({ kind: "workflowStatus" })).toMatchObject({
            steps: [{ state: "verified" }, { state: "recovered" }, { state: "verified" }],
          });
      } finally {
        await client.close();
      }
    },
  );

  it("routes bounded workflow through the engine only after window approval", async () => {
    const identity = { app: "Fixture", title: "Local form", pid: 10, processStart: 123 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      let value = "before";
      const seen = [];
      const identity = ${JSON.stringify(identity)};
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        seen.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "1", ...identity, identity: { processStart: identity.processStart } }];
        const node = { ref: "e1", title: "Model", role: "AXTextField", enabled: true, value };
        if (m.method === "ax.query") result = [node];
        if (m.method === "ax.node") result = node;
        if (m.method === "ax.setValue") value = m.params.value;
        if (m.method === "test.seen") result = seen;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let allow = false;
    const progress: string[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      confirmForeground: async () => {
        throw new Error("Unexpected foreground");
      },
      showOperation: ({ step }) => progress.push(step),
      refreshState: async () => state(),
      authorizeTarget: async (target) => {
        expect(target).toMatchObject({ ...identity, windowId: "1", threadId: "t" });
        return allow;
      },
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Test", agent: "Agent", action });
    try {
      await expect(run({ kind: "screenshot", windowId: "1" })).rejects.toMatchObject({
        code: "declined",
      });
      const action = {
        kind: "workflow",
        windowId: "1",
        identity,
        steps: [{ kind: "set_text", title: "Model", from: "before", value: "after" }],
      } as const;
      expect(await run(action)).toMatchObject({ status: "blocked", failure: { code: "declined" } });
      expect(await client.request("test.seen")).not.toContain("ax.setValue");
      expect(await client.request("test.seen")).not.toContain("capture");
      allow = true;
      expect(await run(action)).toMatchObject({
        status: "completed",
        completed: 1,
        remaining: 0,
        timing: { observedModelRoundtrips: 0, toolCalls: expect.any(Number) },
      });
      expect(progress).toContain("workflow:1/1");
      const methods = await client.request<string[]>("test.seen");
      expect(methods.filter((method) => method === "ax.setValue")).toHaveLength(1);
      expect(methods).not.toContain("click");
    } finally {
      await client.close();
    }
  });

  it("refuses a stale write after approval when the exact title or PID changed", async () => {
    const identity = { app: "Fixture", title: "Local form", pid: 10, processStart: 123 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const identity = ${JSON.stringify(identity)};
      const node = { ref: "e1", title: "Model", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" };
      let title = identity.title, pid = identity.pid, writes = 0;
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "windows") return write(m.id, [{ id: "w", ...identity, title, pid, identity: { processStart: identity.processStart } }]);
        if (m.method === "ax.snapshot") return write(m.id, { complete: true, truncated: false, text: "Fixture" });
        if (m.method === "ax.query") return write(m.id, [node]);
        if (m.method === "ax.node") return write(m.id, node);
        if (m.method === "ax.setValue") { writes += 1; node.value = m.params.value; return write(m.id, null); }
        if (m.method === "test.writes") return write(m.id, writes);
        if (m.method === "test.reset") { title = identity.title; pid = identity.pid; node.value = "before"; return write(m.id, null); }
        if (m.method === "test.mutate") {
          if (m.params.title !== undefined) title = m.params.title;
          if (m.params.pid !== undefined) pid = m.params.pid;
          return write(m.id, null);
        }
        write(m.id, null);
      });
    `);
    let mutation: { title?: string; pid?: number } = {};
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      platform: "darwin",
      confirmForeground: async () => {
        throw new Error("Unexpected foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async () => {
        if (mutation.title !== undefined)
          await client.request("test.mutate", { title: mutation.title });
        if (mutation.pid !== undefined) await client.request("test.mutate", { pid: mutation.pid });
        return true;
      },
    });
    const run = () =>
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: {
          kind: "workflow",
          windowId: "w",
          identity,
          steps: [{ kind: "set_text", title: "Model", from: "before", value: "after" }],
        },
      });
    try {
      const mutations: Array<{ title?: string; pid?: number }> = [
        { title: "Other — Saving..." },
        { title: "Local form copy" },
        { pid: 11 },
      ];
      for (const next of mutations) {
        mutation = next;
        await expect(run()).resolves.toMatchObject({
          status: "blocked",
          completed: 0,
          failure: { code: "stale-ref" },
        });
        await client.request("test.reset");
      }
      expect(await client.request("test.writes")).toBe(0);
      mutation = { title: "Local form — Saving..." };
      await expect(run()).resolves.toMatchObject({ status: "completed", completed: 1 });
      expect(await client.request("test.writes")).toBe(1);
    } finally {
      await client.close();
    }
  });

  it("requires a live global stop listener for input permission", () => {
    expect(
      permissionState(
        { capturePermission: "granted", axPermission: "granted", inputPermission: "granted" },
        false,
      ),
    ).toEqual({ screenRecording: "granted", accessibility: "granted", input: "denied" });
  });
  it("uses fresh trusted Windows process starts instead of accepting reusable pid-only approval", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      let captures = 0;
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        let result = null;
        if (m.method === "windows") result = [{ id: "7", app: "Fixture", title: "Form", pid: 31, identity: null }];
        if (m.method === "capture") captures += 1;
        if (m.method === "test.count") result = captures;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let processStart = 500;
    let allowChange = true;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "win32",
      state: () => state(),
      confirmForeground: async () => false,
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async (target) => {
        expect(target.pid).toBe(31);
        expect(target.processStart).toBe(500);
        if (allowChange) processStart += 1;
        return true;
      },
      readProcessStarts: async (pids) => {
        expect(pids).toEqual([31]);
        return new Map([[31, processStart]]);
      },
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Test", agent: "Agent", action });
    try {
      await expect(run({ kind: "windows" })).resolves.toMatchObject([
        { id: "7", identity: { processStart: 500 } },
      ]);
      await expect(run({ kind: "screenshot", windowId: "7" })).rejects.toMatchObject({
        code: "stale-ref",
      });
      expect(await client.request("test.count")).toBe(0);
      processStart = 500;
      allowChange = false;
      await run({ kind: "screenshot", windowId: "7" });
      expect(await client.request("test.count")).toBe(1);
    } finally {
      await client.close();
    }
  });
  it("treats unavailable Windows input as denied", () => {
    expect(
      permissionState(
        { capturePermission: "granted", axPermission: "granted", inputPermission: "unavailable" },
        true,
      ),
    ).toEqual({ screenRecording: "granted", accessibility: "granted", input: "denied" });
  });
  it("selects the engine build, cache file and stop chord for each platform", () => {
    expect(computerEngineAsset("win32", "x64")).toBe("senpi-desktop-engine-win32-x64.exe");
    expect(computerEngineAsset("win32", "arm64")).toBe("senpi-desktop-engine-win32-arm64.exe");
    expect(computerEngineAsset("darwin", "arm64")).toBe("senpi-desktop-engine-darwin-arm64");
    expect(engineCachePaths("home", "v1", "win32", "x64")[0]).toBe(
      join("home", "computer-engine", "v1", "win32-x64", "senpi-desktop-engine.exe"),
    );
    expect(engineCachePaths("home", "v1", "darwin", "x64")[0]).toBe(
      join("home", "computer-engine", "v1", "darwin-x64", "senpi-desktop-engine"),
    );
    expect(computerStopChord("win32")).toBe("ctrl+alt+shift+escape");
    expect(computerStopChord("darwin")).toBe("ctrl+alt+cmd+escape");
  });
  it.each(["x64", "arm64"] as const)("uses only the patched Mac engine on %s", async (arch) => {
    const home = await mkdtemp(join(tmpdir(), "cox-computer-engine-"));
    directories.push(home);
    const resources = join(home, "Resources");
    const old = engineCachePaths(home, COMPUTER_ENGINE_RELEASE, "darwin", arch)[0]!;
    await mkdir(dirname(old), { recursive: true });
    await writeFile(old, "old engine");
    const dev = join(
      home,
      "computer-engine",
      MAC_COMPUTER_ENGINE_BUILD,
      `darwin-${arch}`,
      "senpi-desktop-engine",
    );
    await expect(resolveComputerEngine(home, "darwin", arch, undefined)).rejects.toThrow(
      `node scripts/build-mac-computer-engine.mjs --output ${JSON.stringify(dev)} --arch ${arch}`,
    );
    await mkdir(dirname(dev), { recursive: true });
    await writeFile(dev, "local build");
    await expect(resolveComputerEngine(home, "darwin", arch, undefined)).resolves.toBe(dev);
    await expect(resolveComputerEngine(home, "darwin", arch, resources)).rejects.toThrow(
      "The Cox installation is missing its computer engine",
    );
    const bundled = join(resources, "senpi-desktop-engine");
    await mkdir(resources);
    await writeFile(bundled, "bundled build");
    await expect(resolveComputerEngine(home, "darwin", arch, resources)).resolves.toBe(bundled);
  });
  it("keeps the stop latch until explicit resume", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:null})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    await executor.stop();
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "click", windowId: "w", x: 1, y: 1 },
      }),
    ).rejects.toMatchObject({ code: "stopped" });
    await executor.resume();
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "click", windowId: "w", x: 1, y: 1 },
      }),
    ).resolves.toBeNull();
    await client.close();
  });
  it("maps a macOS PermissionDenied to missing permissions", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'permission'}})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state("denied"),
      platform: "darwin",
    });
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "click", windowId: "w", x: 1, y: 1 },
      }),
    ).rejects.toMatchObject({
      code: "permission",
      missing: ["screenRecording", "accessibility", "input"],
    });
    await client.close();
  });
  it("reports a Windows PermissionDenied as an administrator app refusal", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'elevated'}})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      platform: "win32",
    });
    const refused = executor.execute({
      threadId: "t",
      threadTitle: "Thread",
      agent: "Agent",
      action: { kind: "type", windowId: "w", text: "x" },
    });
    await expect(refused).rejects.toMatchObject({
      code: "permission",
      recovery: "Run that app without administrator rights, or start Cox as administrator.",
    });
    await expect(refused).rejects.not.toHaveProperty("missing");
    await client.close();
  });
  it("uses foreground delivery only for windows the user approved in that thread", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{method:m.method,params:m.params}})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (threadId: string, action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    await expect(run("a", { kind: "type", windowId: "w", text: "x" })).resolves.toMatchObject({
      params: { opts: { deliveryMode: "background" } },
    });
    await expect(
      run("a", { kind: "foreground", windowId: "w", reason: "Background input was refused" }),
    ).resolves.toEqual({ method: "raiseWindow", params: { windowId: "w" } });
    await expect(run("a", { kind: "type", windowId: "w", text: "x" })).resolves.toMatchObject({
      params: { opts: { deliveryMode: "background" } },
    });
    await expect(
      run("a", { kind: "type", windowId: "w", text: "x", delivery: "foreground" }),
    ).resolves.toMatchObject({
      params: { opts: { deliveryMode: "foreground" } },
    });
    await expect(run("b", { kind: "type", windowId: "w", text: "x" })).resolves.toMatchObject({
      params: { opts: { deliveryMode: "background" } },
    });
    await executor.threadEvent("a", "completed");
    await expect(run("a", { kind: "type", windowId: "w", text: "x" })).resolves.toMatchObject({
      params: { opts: { deliveryMode: "background" } },
    });
    await client.close();
  });
  it("does not use the macOS focus-borrowing paths by default", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      const field = { ref: "e1", role: "AXTextField" };
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "1", app: "Fixture", title: "Form", pid: 10, identity: { processStart: 5 } }];
        if (m.method === "ax.query") result = [field];
        if (m.method === "ax.node") result = field;
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => {
        throw new Error("Background input must not request foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "uiTree", windowId: "1" });
      for (const action of [
        { kind: "click", windowId: "1", x: 5, y: 5 },
        { kind: "scroll", windowId: "1", x: 5, y: 5, dx: 0, dy: 10 },
        { kind: "type", windowId: "1", text: "Demo" },
        { kind: "press", windowId: "1", keys: ["tab"] },
        { kind: "element", ref: "e1", action: "focus" },
        { kind: "element", ref: "e1", action: "press" },
        { kind: "element", ref: "e1", action: "click" },
        { kind: "element", ref: "e1", action: "typeText", value: "Demo" },
      ] as const)
        await expect(run(action)).rejects.toMatchObject({ code: "background-unavailable" });
      await expect(
        run({ kind: "element", ref: "e1", action: "setValue", value: "Demo" }),
      ).resolves.toBeNull();
      const methods = await client.request<string[]>("test.methods");
      expect(
        methods.filter(
          (method) => !["windows", "ax.query", "ax.node", "test.methods"].includes(method),
        ),
      ).toEqual(["ax.setValue"]);
    } finally {
      await client.close();
    }
  });
  it("rejects Windows UI Automation value writes before any background action is sent", async () => {
    const identity = { app: "Fixture", title: "Form", pid: 10, processStart: 5 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      const identity = ${JSON.stringify(identity)};
      const field = { ref: "e1", title: "Name", role: "Edit", value: "before", enabled: true };
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "1", ...identity, identity }];
        if (m.method === "ax.query") result = [field];
        if (m.method === "ax.node") result = field;
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "win32",
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => {
        throw new Error("Default input must not request foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "uiTree", windowId: "1" });
      await expect(
        run({ kind: "element", ref: "e1", action: "setValue", value: "after" }),
      ).rejects.toMatchObject({ code: "background-unavailable" });
      await expect(
        run({ kind: "fillForm", windowId: "1", fields: [{ title: "Name", value: "after" }] }),
      ).rejects.toMatchObject({ code: "background-unavailable" });
      await expect(
        run({
          kind: "workflow",
          windowId: "1",
          identity,
          steps: [{ kind: "set_text", title: "Name", from: "before", value: "after" }],
        }),
      ).resolves.toMatchObject({ status: "blocked", failure: { code: "background-unavailable" } });
      const methods = await client.request<string[]>("test.methods");
      expect(methods).not.toContain("ax.setValue");
      expect(methods).not.toContain("control.grant");
      expect(methods).not.toContain("raiseWindow");
    } finally {
      await client.close();
    }
  });
  it("opens the engine session without the virtual cursor overlay", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cox-computer-engine-"));
    directories.push(directory);
    const source = join(directory, "engine.cjs");
    await writeFile(
      source,
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);const result=m.method==='engine.hello'?{abi:'senpi-desktop/1',protocolVersion:'1'}:{resumeToken:'token',capabilities:m.params};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    const opened = await openEngine(process.execPath, [source]);
    expect(opened.capabilities).toEqual({ showCursor: false, reportMode: "object" });
    expect(opened.resumeToken).toBe("token");
    await opened.client.close();
  });
  it("reports the engine's launch refusal and logs its stderr", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cox-computer-engine-"));
    directories.push(directory);
    const source = join(directory, "engine.cjs");
    await writeFile(
      source,
      `process.stderr.write('SENPI_DESKTOP_LAUNCH_REFUSED {"version":1,"reason":"self-responsible"}\\n');process.stderr.write('senpi-desktop-engine: refusing to run as its own responsible process (pid 7)\\n');process.exitCode=1;`,
    );
    const logged: string[] = [];
    const failure = await openEngine(process.execPath, [source], {
      onStderr: (line) => logged.push(line),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ComputerEngineExitError);
    expect(failure).toMatchObject({
      launchRefusal: "self-responsible",
      message:
        "Computer engine refused to start (self-responsible): senpi-desktop-engine: refusing to run as its own responsible process (pid 7)",
    });
    expect(logged).toEqual([
      'SENPI_DESKTOP_LAUNCH_REFUSED {"version":1,"reason":"self-responsible"}',
      "senpi-desktop-engine: refusing to run as its own responsible process (pid 7)",
    ]);
  });
  it("keeps the engine's last stderr line when it exits without a launch refusal", async () => {
    const client = await fakeEngine(
      `process.stderr.write('engine: capture backend failed\\n');process.exitCode=3;`,
    );
    const closed = new Promise<Error>((resolve) => client.onClose(resolve));
    expect((await closed).message).toBe(
      "Computer engine exited (3): engine: capture backend failed",
    );
  });
  it("times out an engine request after more than 120 seconds on a fake clock", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const cancelled = [];
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) {
          if (m.method === "$/cancel") cancelled.push(m.params);
          return;
        }
        if (m.method === "test.cancelled")
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: cancelled }) + "\\n");
      });
    `);
    vi.useFakeTimers();
    try {
      let settled = false;
      const timedOut = client
        .request("test.hold", {}, 125_000, "long", true)
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true;
        });
      await vi.advanceTimersByTimeAsync(124_999);
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await timedOut).toMatchObject({
        message: "Computer engine request timed out: test.hold",
      });
      await expect(client.request("test.cancelled")).resolves.toEqual([{ id: 1 }]);
    } finally {
      vi.useRealTimers();
      await client.close();
    }
  });
  it("traces element action, role, delivery and key window without typed text", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});let windows=0;rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;let result=null;const node={ref:'e7',role:'AXTextField'};if(m.method==='windows'){windows++;result=[{id:'1',app:windows<2?'Safari':'Google Chrome',pid:windows<2?10:20,title:'Secret page',focused:true},{id:'2',app:'Other',pid:30,title:'x',focused:false}]}if(m.method==='ax.query')result=[node];if(m.method==='ax.node')result=node;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    const entries: unknown[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      trace: (entry) => entries.push(entry),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Codex", action });
    await run({ kind: "uiTree", windowId: "1", role: "AXTextField" });
    await run({ kind: "element", ref: "e7", action: "typeText", value: "private words" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      threadId: "t",
      agent: "Codex",
      kind: "element",
      elementAction: "typeText",
      role: "AXTextField",
      keyWindowBefore: { app: "Safari", pid: 10, windowId: "1" },
      keyWindowAfter: { app: "Google Chrome", pid: 20, windowId: "1" },
      outcome: "ok",
    });
    expect(JSON.stringify(entries)).not.toMatch(/private words|Secret page/);
    await client.close();
  });
  it("holds background input while the user is active and sends nothing", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='windows'?[]:m.method})+'\\n')});`,
    );
    let idle = 0;
    let waits = 0;
    const steps: string[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => steps.push(input.step),
      refreshState: async () => state(),
      platform: "linux",
      userIdleMs: () => idle,
      wait: async () => {
        waits += 1;
        if (waits === 3) idle = 1_500;
      },
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    await expect(run({ kind: "windows" })).resolves.toEqual([]);
    expect(waits).toBe(0);
    await expect(run({ kind: "type", windowId: "w", text: "x" })).resolves.toBe("typeText");
    expect(waits).toBe(3);
    expect(steps).toContain("waiting-user");
    idle = 0;
    waits = 0;
    const busy = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      userIdleMs: () => idle,
      wait: async () => {
        waits += 1;
      },
    });
    await expect(
      busy.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "element", ref: "e1", action: "press" },
      }),
    ).rejects.toMatchObject({ code: "background-unavailable" });
    expect(waits).toBe(USER_PAUSE_LIMIT_MS / 250);
    await client.close();
  });
  it("holds background input while the user actively types and keeps the owning agent", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const identity = { app: "Fixture", title: "Doc", pid: 10, processStart: 5 };
      const methods = [];
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "w", ...identity, identity: { windowNumber: "w", pid: 10, processStart: 5 } }];
        if (m.method === "test.methods") result = methods;
        if (m.method === "typeText") result = { method: m.method, params: m.params };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let idle = 0;
    let waits = 0;
    const waiting = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      platform: "linux",
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      userIdleMs: () => idle,
      wait: async () => {
        waits += 1;
        if (waits === 1) {
          waiting.resolve();
          await gate.promise;
          idle = 1_500;
        }
      },
    });
    const running = executor.execute({
      threadId: "t",
      threadTitle: "Thread",
      agent: "Agent",
      action: { kind: "type", windowId: "w", text: "private text" },
    });
    try {
      await waiting.promise;
      expect(await executor.panel("t", false)).toMatchObject({ mode: "active", owner: "Agent" });
      expect(
        (await client.request<string[]>("test.methods")).filter((method) => method === "typeText"),
      ).toEqual([]);
      gate.resolve();
      await expect(running).resolves.toMatchObject({
        method: "typeText",
        params: { target: "w", text: "private text" },
      });
      expect(
        (await client.request<string[]>("test.methods")).filter((method) => method === "typeText"),
      ).toHaveLength(1);
    } finally {
      gate.resolve();
      await client.close();
    }
  });
  it("cancels only the stopped thread's active and queued actions", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});const timers=new Map();rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='$/cancel'){const timer=timers.get(m.params.id);if(timer){clearTimeout(timer);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.params.id,error:{code:-32017,message:'cancelled'}})+'\\n')}return}if(m.id!==undefined){const timer=setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:null})+'\\n'),100);timers.set(m.id,timer)}});`,
    );
    let running!: () => void;
    const began = new Promise<void>((resolve) => {
      running = resolve;
    });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => {
        if (input.threadId === "a") running();
      },
      refreshState: async () => state(),
    });
    const first = executor.execute({
      threadId: "a",
      threadTitle: "A",
      agent: "Agent",
      action: { kind: "click", windowId: "w", x: 1, y: 1 },
    });
    await began;
    const second = executor.execute({
      threadId: "a",
      threadTitle: "A",
      agent: "Agent",
      action: { kind: "click", windowId: "w", x: 2, y: 2 },
    });
    const other = executor.execute({
      threadId: "b",
      threadTitle: "B",
      agent: "Agent",
      action: { kind: "click", windowId: "w", x: 3, y: 3 },
    });
    executor.cancelThread("a");
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    await expect(other).resolves.toBeNull();
    await client.close();
  });
  it("keeps two threads' workflows, approvals and panel ownership separate", async () => {
    const identity = { app: "Fixture", title: "Local form", pid: 10, processStart: 123 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const identity = ${JSON.stringify(identity)};
      const nodes = [
        { ref: "first", title: "First", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
        { ref: "second", title: "Second", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
      ];
      const approvals = [];
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "test.approvals") return write(m.id, approvals);
        if (m.method === "windows") return write(m.id, [{ id: "w", ...identity, identity: { processStart: identity.processStart } }]);
        if (m.method === "ax.snapshot") return write(m.id, { complete: true, truncated: false, text: "Fixture" });
        if (m.method === "ax.query") return write(m.id, nodes.filter(n => n.title === m.params.query.title));
        if (m.method === "ax.node") return write(m.id, nodes.find(n => n.ref === m.params.ref));
        if (m.method === "ax.setValue") {
          const node = nodes.find(n => n.ref === m.params.ref);
          if (node) node.value = m.params.value;
          return write(m.id, null);
        }
        if (m.method === "test.approve") { approvals.push(m.params.threadId); return write(m.id, null); }
        write(m.id, null);
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async (target) => {
        await client.request("test.approve", { threadId: target.threadId });
        return true;
      },
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (threadId: string, agent: string, title: string, value: string) =>
      executor.execute({
        threadId,
        threadTitle: threadId,
        agent,
        action: {
          kind: "workflow",
          windowId: "w",
          identity,
          steps: [{ kind: "set_text", title, from: "before", value }],
        },
      });
    const status = (threadId: string) =>
      executor.execute({
        threadId,
        threadTitle: threadId,
        agent: "Agent",
        action: { kind: "workflowStatus" },
      });
    try {
      const [first, second] = await Promise.all([
        run("t1", "Agent One", "First", "after one"),
        run("t2", "Agent Two", "Second", "after two"),
      ]);
      expect(first).toMatchObject({ status: "completed", completed: 1 });
      expect(second).toMatchObject({ status: "completed", completed: 1 });
      expect(await client.request("test.approvals")).toEqual(["t1", "t2"]);
      expect(await status("t1")).toMatchObject({ status: "completed", completed: 1 });
      expect(await status("t2")).toMatchObject({ status: "completed", completed: 1 });
      expect(await executor.panel("t1", false)).toMatchObject({
        owner: "Agent One",
        receipt: { status: "completed", completed: 1, total: 1 },
      });
      expect(await executor.panel("t2", false)).toMatchObject({
        owner: "Agent Two",
        receipt: { status: "completed", completed: 1, total: 1 },
      });
      await executor.threadEvent("t1", "completed");
      expect(await executor.panel("t2", false)).toMatchObject({
        owner: "Agent Two",
        receipt: { status: "completed", completed: 1, total: 1 },
      });
    } finally {
      await client.close();
    }
  });
  it("asks once, raises the window and sends foreground input when a call requests it", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{method:m.method,params:m.params}})+'\\n')});`,
    );
    const confirmations: string[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async ({ windowId }) => {
        confirmations.push(windowId);
        return windowId !== "refused";
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    await expect(
      run({ kind: "press", windowId: "w", keys: ["cmd", "s"], delivery: "foreground" }),
    ).resolves.toEqual({
      method: "keyChord",
      params: { target: "w", keys: ["cmd", "s"], opts: { deliveryMode: "foreground" } },
    });
    await expect(
      run({ kind: "type", windowId: "w", text: "x", delivery: "foreground" }),
    ).resolves.toMatchObject({ params: { opts: { deliveryMode: "foreground" } } });
    expect(confirmations).toEqual(["w"]);
    await expect(
      run({ kind: "type", windowId: "w", text: "x", delivery: "background" }),
    ).resolves.toMatchObject({ params: { opts: { deliveryMode: "background" } } });
    await expect(
      run({ kind: "press", windowId: "refused", keys: ["escape"], delivery: "foreground" }),
    ).rejects.toMatchObject({ code: "declined" });
    expect(confirmations).toEqual(["w", "refused"]);
    await client.close();
  });
  it("releases a foreground lease only for its owner", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});const methods=[];rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;methods.push(m.method);let result={method:m.method,params:m.params};if(m.method==='test.methods')result=methods;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    let confirmations = 0;
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => {
        confirmations += 1;
        return true;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (threadId: string, action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    await run("a", { kind: "foreground", windowId: "w", reason: "Needs keys" });
    await expect(
      run("b", { kind: "foreground", windowId: "w", reason: "Steal" }),
    ).rejects.toMatchObject({ code: "busy" });
    expect(confirmations).toBe(1);
    await executor.threadEvent("b", "completed");
    expect(await client.request<string[]>("test.methods")).not.toContain("control.revoke");
    await expect(
      run("a", { kind: "type", windowId: "w", text: "x", delivery: "foreground" }),
    ).resolves.toMatchObject({ params: { opts: { deliveryMode: "foreground" } } });
    expect(confirmations).toBe(1);
    await executor.threadEvent("a", "completed");
    expect(await client.request<string[]>("test.methods")).toContain("control.revoke");
    await run("a", { kind: "foreground", windowId: "w", reason: "Again" });
    expect(confirmations).toBe(2);
    await client.close();
  });
  it.each([
    [
      -32003,
      'window 56556 is one of 2 windows in its application; macOS delivers background keystrokes to whichever window the application treats as key, so retry with delivery:"foreground" or use ax actions',
      "background-unavailable",
      'delivery:"foreground"',
    ],
    [-32004, "window '999999' was not found; it may be closed", "not-found", "computer_windows"],
    [-32007, "frame f1 is stale", "stale-frame", "computer_screenshot"],
    [-32008, "ref e4 is stale", "stale-ref", "computer_ui_tree"],
    [
      -32010,
      "accessibility window for native window 56582 ('') was not found",
      "ax-not-found",
      "computer_click",
    ],
    [-32010, "AXPress failed", "ax-action-failed", "computer_ui_tree"],
    [-32009, "AXPress is not supported", "ax-unsupported", "computer_press"],
    [-32024, "the user was typing", "user-intervened", "never repeat"],
  ] as const)(
    "reports engine error %i as a specific failure with its own recovery",
    async (engineCode, message, code, recovery) => {
      const client = await fakeEngine(
        `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:${engineCode},message:${JSON.stringify(message)}}})+'\\n')});`,
      );
      const executor = new ComputerExecutor(client, "resume", {
        state: () => state(),
        confirmForeground: async () => true,
        showOperation: () => {},
        refreshState: async () => state(),
      });
      const failure = executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "press", windowId: "w", keys: ["escape"] },
      });
      await expect(failure).rejects.toMatchObject({ code, message });
      await expect(failure).rejects.toMatchObject({
        recovery: expect.stringContaining(recovery),
      });
      await expect(failure).rejects.not.toMatchObject({
        recovery: expect.stringContaining("Tools"),
      });
      await client.close();
    },
  );
  it("names the engine state when computer control is not ready without missing permissions", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',()=>{});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => ({ ...state(), engine: "error", ready: false }),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "type", windowId: "w", text: "x" },
      }),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("engine: error"),
      recovery: expect.stringContaining("Re-check"),
    });
    await client.close();
  });
  it("lets settled macOS windows be filtered by bundle id or English bundle name", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:[{id:'1',app:'\u6587\u672c\u7f16\u8f91',pid:10,title:'Notes'},{id:'2',app:'\u8ba1\u7b97\u5668',pid:20,title:''}]})+'\\n')});`,
    );
    const waits: number[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      platform: "darwin",
      wait: async (ms) => {
        waits.push(ms);
      },
      appIdentity: async (pid) =>
        pid === 10
          ? { bundleId: "com.apple.TextEdit", name: "TextEdit" }
          : { bundleId: "com.apple.calculator", name: "Calculator" },
    });
    const windows = (app: string) =>
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "windows", app },
      });
    await expect(windows("TextEdit")).resolves.toEqual([
      {
        id: "1",
        app: "\u6587\u672c\u7f16\u8f91",
        pid: 10,
        title: "Notes",
        bundleId: "com.apple.TextEdit",
        bundleName: "TextEdit",
      },
    ]);
    await expect(windows("com.apple.calc")).resolves.toMatchObject([{ id: "2" }]);
    await expect(windows("\u6587\u672c")).resolves.toMatchObject([{ id: "1" }]);
    expect(waits).toEqual([WINDOW_SETTLE_MS, WINDOW_SETTLE_MS, WINDOW_SETTLE_MS]);
    await client.close();
  });
  it("returns declined when foreground confirmation is rejected", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:null})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => false,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "foreground", windowId: "w", reason: "Needs focus" },
      }),
    ).rejects.toMatchObject({ code: "declined" });
    await client.close();
  });
  it("renders every overlay operation state", () => {
    const expected = {
      operating: ["executing-tool", "Executing tool", "stop"],
      "waiting-model": ["waiting-model", "Waiting for model", "stop"],
      "waiting-confirmation": ["waiting-confirmation", "Waiting for confirmation", "stop"],
      completed: ["completed", "Completed", "dismiss"],
      failed: ["failed", "Failed", "settings"],
      stopped: ["stopped", "Stopped", "resume"],
    } as const;
    for (const value of Object.keys(expected) as (keyof typeof expected)[]) {
      const [state, label, action] = expected[value];
      const html = createComputerOverlayPage("en", {
        threadId: "thread",
        environmentId: "env",
        threadTitle: "Title",
        agent: "Agent",
        step: "Typing",
        state: value,
      });
      expect(overlayState(html)).toEqual({ state, text: label });
      expect(overlayActionVisible(html, action)).toBe(true);
    }
  });
  it("distinguishes waiting for the user from executing and waiting for the model", () => {
    const overlay = {
      threadId: "thread",
      environmentId: "env",
      threadTitle: "Title",
      agent: "Agent",
    };
    expect(
      overlayState(
        createComputerOverlayPage("zh-CN", {
          ...overlay,
          state: "operating",
          step: "waiting-user",
        }),
      ),
    ).toEqual({ state: "waiting-user", text: "等待你暂停操作" });
    expect(
      overlayState(
        createComputerOverlayPage("en", { ...overlay, state: "operating", step: "click" }),
      ),
    ).toEqual({ state: "executing-tool", text: "Executing tool" });
    const waitingModel = createComputerOverlayPage("en", {
      ...overlay,
      state: "waiting-model",
      step: "screenshot",
      image: "data:image/png;base64,preview",
    });
    expect(overlayState(waitingModel)).toEqual({
      state: "waiting-model",
      text: "Waiting for model",
    });
    const image = [...waitingModel.matchAll(/<img\b[^>]*>/g)]
      .map((match) => match[0])
      .find((tag) => tag.includes("data:image/png;base64,preview"));
    expect(image).toContain("Target window screenshot");
  });
  it("keeps a form checkpoint's resume metadata separate from its screenshot", () => {
    const capture = {
      mimeType: "image/png",
      data: "checkpoint-image",
      width: 640,
      height: 480,
      frameId: "final",
    };
    const checkpoint = {
      window: "window:form",
      completed: [0],
      remaining: [1, 2],
      status: "blocked",
      failure: { code: "user-intervened" },
    };
    expect(prepareComputerActionReply("fillForm", { ...checkpoint, capture })).toEqual({
      result: checkpoint,
      image: capture,
      state: "operating",
      step: "waiting-user",
    });
    expect(
      prepareComputerActionReply("fillForm", { ...checkpoint, failure: { code: "cancelled" } }),
    ).toMatchObject({ state: "stopped", image: undefined });
    expect(
      prepareComputerActionReply("fillForm", { ...checkpoint, failure: { code: "stale" } }),
    ).toMatchObject({ state: "failed", step: "form-blocked" });
    expect(prepareComputerActionReply("screenshot", capture)).toMatchObject({
      result: { frameId: "final", width: 640, height: 480 },
      image: capture,
      state: "waiting-model",
    });
  });
  it("cancels one queued call without disturbing its thread", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});let held=null;const write=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;if(m.method==='click'){held=()=>write(m.id,{method:'click',params:m.params});process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'test.clickHeld'})+'\\n');return;}if(m.method==='test.release'){held?.();held=null;write(m.id,null);return;}write(m.id,{method:m.method,params:m.params});});`,
    );
    const clickHeld = engineEvents(client, "test.clickHeld");
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => {
        if (input.threadId === "t") started();
      },
      refreshState: async () => state(),
    });
    const run = (
      action: Parameters<ComputerExecutor["execute"]>[0]["action"],
      signal?: AbortSignal,
    ) => executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action }, signal);
    const first = run({ kind: "click", windowId: "w", x: 1, y: 1 });
    await running;
    const controller = new AbortController();
    const second = run({ kind: "click", windowId: "w", x: 2, y: 2 }, controller.signal);
    controller.abort();
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    await clickHeld(1);
    await client.request("test.release");
    await expect(first).resolves.toMatchObject({ method: "click" });
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      run({ kind: "click", windowId: "w", x: 3, y: 3 }, aborted.signal),
    ).rejects.toMatchObject({
      code: "cancelled",
    });
    await client.close();
  });
  it("stops a late foreground confirmation and releases the queue", async () => {
    const identity = { app: "Fixture", title: "Local", pid: 10, processStart: 5 };
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});const identity=${JSON.stringify(identity)};const methods=[];rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;methods.push(m.method);let result={method:m.method,params:m.params};if(m.method==='windows')result=[{id:'w',...identity,identity:{processStart:identity.processStart}}];if(m.method==='test.methods')result=methods;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    const prompt = Promise.withResolvers<boolean>();
    let prompted!: () => void;
    const waiting = new Promise<void>((resolve) => {
      prompted = resolve;
    });
    const targetSignals: Array<AbortSignal | undefined> = [];
    const confirmSignals: Array<AbortSignal | undefined> = [];
    const confirmations: Array<{ app?: string; title?: string }> = [];
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async (target) => {
        targetSignals.push(target.signal);
        return true;
      },
      confirmForeground: async (input) => {
        confirmations.push(input);
        confirmSignals.push(input.signal);
        prompted();
        return prompt.promise;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const controller = new AbortController();
    const run = (
      action: Parameters<ComputerExecutor["execute"]>[0]["action"],
      signal?: AbortSignal,
    ) => executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action }, signal);
    const foreground = run(
      { kind: "foreground", windowId: "w", reason: "Needs keys" },
      controller.signal,
    );
    await waiting;
    controller.abort();
    await expect(foreground).rejects.toMatchObject({ code: "cancelled" });
    await expect(run({ kind: "type", windowId: "w", text: "ok" })).resolves.toMatchObject({
      method: "typeText",
    });
    prompt.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(targetSignals[0]?.aborted).toBe(true);
    expect(confirmSignals).toHaveLength(1);
    expect(confirmSignals[0]?.aborted).toBe(true);
    expect(confirmations[0]).toMatchObject({ app: identity.app, title: identity.title });
    const methods = await client.request<string[]>("test.methods");
    expect(methods).not.toContain("control.grant");
    expect(methods).not.toContain("raiseWindow");
    await client.close();
  });
  it("stops a workflow before dispatch when a late approval arrives after abort", async () => {
    const identity = { app: "Fixture", title: "Local", pid: 10, processStart: 5 };
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});const identity=${JSON.stringify(identity)};const node={ref:'e1',title:'Model',role:'AXTextField',enabled:true,value:'before'};const methods=[];rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;methods.push(m.method);let result=null;if(m.method==='windows')result=[{id:'w',...identity,identity:{processStart:identity.processStart}}];if(m.method==='ax.snapshot')result={complete:true,truncated:false,text:'Fixture'};if(m.method==='ax.query')result=[node];if(m.method==='ax.node')result=node;if(m.method==='test.methods')result=methods;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    const approval = Promise.withResolvers<boolean>();
    let requested!: () => void;
    const waiting = new Promise<void>((resolve) => {
      requested = resolve;
    });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      authorizeTarget: async () => {
        requested();
        return approval.promise;
      },
      confirmForeground: async () => {
        throw new Error("Unexpected foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const controller = new AbortController();
    const result = executor.execute(
      {
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: {
          kind: "workflow",
          windowId: "w",
          identity,
          steps: [{ kind: "set_text", title: "Model", from: "before", value: "after" }],
        },
      },
      controller.signal,
    );
    await waiting;
    controller.abort();
    approval.resolve(true);
    await expect(result).resolves.toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "cancelled" },
    });
    expect(await client.request<string[]>("test.methods")).not.toContain("ax.setValue");
    await client.close();
  });
  it("separates execution time from queue, approvals and idle waits and reports timing", async () => {
    const identity = { app: "Fixture", title: "Local", pid: 10, processStart: 5 };
    let clock = 0;
    let idle = 0;
    let requireIdle = false;
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const identity = ${JSON.stringify(identity)};
      const node = { ref: "e1", title: "Model", role: "AXTextField", enabled: true, value: "before" };
      let held = null;
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "click") { held = () => write(m.id, { method: "click", params: m.params }); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.clickHeld" }) + "\\n"); return; }
        if (m.method === "test.release") { held?.(); held = null; write(m.id, null); return; }
        if (m.method === "windows") return write(m.id, [{ id: "w", ...identity, identity: { processStart: identity.processStart } }]);
        if (m.method === "ax.snapshot") return write(m.id, { complete: true, truncated: false, text: "Fixture" });
        if (m.method === "ax.query") return write(m.id, [node]);
        if (m.method === "ax.node") return write(m.id, node);
        if (m.method === "ax.setValue") node.value = m.params.value;
        write(m.id, null);
      });
    `);
    const clickHeld = engineEvents(client, "test.clickHeld");
    const executor = new ComputerExecutor(client, "resume", {
      now: () => clock,
      state: () => state(),
      authorizeTarget: async () => {
        requireIdle = true;
        clock += 100_000;
        return true;
      },
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      userIdleMs: () => (requireIdle ? idle : 2_000),
      wait: async () => {
        if (idle === 0) {
          clock += 100_000;
          idle = 2_000;
        }
      },
      platform: "linux",
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    const first = run({ kind: "click", windowId: "w", x: 1, y: 1 });
    await clickHeld(1);
    idle = 0;
    const workflow = run({
      kind: "workflow",
      windowId: "w",
      identity,
      steps: [{ kind: "set_text", title: "Model", from: "before", value: "after" }],
    });
    clock += 50_000;
    await client.request("test.release");
    await expect(first).resolves.toMatchObject({ method: "click" });
    const result = (await workflow) as {
      status: string;
      timing: Record<string, number>;
    };
    expect(result.status).toBe("completed");
    expect(result.timing).toMatchObject({
      elapsedMs: 250_000,
      queueMs: 50_000,
      executionMs: 0,
      approvalMs: 100_000,
      idleWaitMs: 100_000,
      userWaitMs: 200_000,
      observedModelRoundtrips: 0,
    });
    expect(result.timing.toolCalls).toBeGreaterThan(0);
    await client.close();
  });
  it("enforces the execution budget after excluding queue and waits", async () => {
    let clock = 0;
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:[]})+'\\n')});`,
    );
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      now: () => clock,
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      wait: async () => {
        clock += 46_000;
      },
    });
    await expect(
      executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "windows" },
      }),
    ).rejects.toMatchObject({ code: "timeout" });
    await client.close();
  });
  it("protects element writes including typeText and rejects stale references", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "ax.node") {
          if (m.params.ref === "secret") result = { ref: "secret", role: "AXTextField", secure: true };
          if (m.params.ref === "password") result = { ref: "password", role: "AXTextField", nativeRole: "AXPasswordField" };
          if (m.params.ref === "stale") result = { ref: "other", role: "AXTextField" };
          if (m.params.ref === "missing") result = null;
          if (m.params.ref === "field") result = { ref: "field", role: "AXTextField" };
        }
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      platform: "linux",
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    await expect(
      run({ kind: "element", ref: "secret", action: "typeText", value: "private" }),
    ).rejects.toMatchObject({ code: "protected" });
    await expect(
      run({ kind: "element", ref: "password", action: "setValue", value: "private" }),
    ).rejects.toMatchObject({ code: "protected" });
    await expect(
      run({ kind: "element", ref: "stale", action: "typeText", value: "x" }),
    ).rejects.toMatchObject({ code: "stale-ref" });
    await expect(run({ kind: "element", ref: "missing", action: "press" })).rejects.toMatchObject({
      code: "stale-ref",
    });
    await run({ kind: "element", ref: "field", action: "typeText", value: "safe" });
    const methods = await client.request<string[]>("test.methods");
    expect(methods.filter((method) => method.startsWith("ax.") && method !== "ax.node")).toEqual([
      "ax.typeText",
    ]);
    expect(methods.filter((method) => method === "ax.typeText")).toHaveLength(1);
    await client.close();
  });
  it("stops a form before the next field when the request is aborted", async () => {
    const identity = { app: "Fixture", title: "Local", pid: 10, processStart: 5 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const identity = ${JSON.stringify(identity)};
      const nodes = [
        { ref: "first", title: "First", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
        { ref: "second", title: "Second", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before" },
      ];
      const methods = [];
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [{ id: "w", ...identity, identity: { processStart: identity.processStart } }];
        if (m.method === "ax.query") result = nodes.filter(n => n.title === m.params.query.title);
        if (m.method === "ax.node") result = nodes.find(n => n.ref === m.params.ref);
        if (m.method === "ax.setValue") nodes.find(n => n.ref === m.params.ref).value = m.params.value;
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const controller = new AbortController();
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => {
        if (input.step === "fillForm:1/2") controller.abort();
      },
      refreshState: async () => state(),
      platform: "linux",
    });
    const result = executor.execute(
      {
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: {
          kind: "fillForm",
          windowId: "w",
          fields: [
            { title: "First", value: "one" },
            { title: "Second", value: "two" },
          ],
        },
      },
      controller.signal,
    );
    await expect(result).resolves.toMatchObject({
      status: "blocked",
      completed: 1,
      failure: { code: "cancelled" },
    });
    const methods = await client.request<string[]>("test.methods");
    expect(methods.filter((method) => method === "ax.setValue")).toHaveLength(1);
    await client.close();
  });
  it("revokes every foreground lease on an emergency stop", async () => {
    const client = await fakeEngine(
      `const rl=require('node:readline').createInterface({input:process.stdin});const methods=[];rl.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;methods.push(m.method);let result={method:m.method,params:m.params};if(m.method==='test.methods')result=methods;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    let confirmations = 0;
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => {
        confirmations += 1;
        return true;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
    await executor.latchFromEngine();
    expect(await client.request<string[]>("test.methods")).toContain("control.revoke");
    await executor.resume();
    await run({ kind: "foreground", windowId: "w", reason: "Again" });
    expect(confirmations).toBe(2);
    await client.close();
  });
  it("runs nonconflicting reads concurrently and serializes writes per target", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const heldReads = [];
      const heldClicks = [];
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "capture") {
          heldReads.push(() => write(m.id, { mimeType: "image/png", width: 10, height: 10, frameId: "f", data: "image" }));
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.readHeld" }) + "\\n");
          return;
        }
        if (m.method === "click") {
          heldClicks.push(() => write(m.id, { method: "click", params: m.params }));
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.clickHeld" }) + "\\n");
          return;
        }
        if (m.method === "test.releaseReads") {
          for (const send of heldReads.splice(0)) send();
          write(m.id, null);
          return;
        }
        if (m.method === "test.releaseClicks") {
          for (const send of heldClicks.splice(0)) send();
          write(m.id, null);
          return;
        }
        write(m.id, null);
      });
    `);
    const readHeld = engineEvents(client, "test.readHeld");
    const clickHeld = engineEvents(client, "test.clickHeld");
    const started = new Set<string>();
    const waiters = new Map<string, Array<() => void>>();
    const waitStarted = (threadId: string) =>
      started.has(threadId)
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.set(threadId, [...(waiters.get(threadId) ?? []), resolve]);
          });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => {
        if (started.has(input.threadId)) return;
        started.add(input.threadId);
        for (const resolve of waiters.get(input.threadId) ?? []) resolve();
        waiters.delete(input.threadId);
      },
      refreshState: async () => state(),
    });
    const run = (threadId: string, action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    const read1 = run("r1", { kind: "screenshot", windowId: "w" });
    const read2 = run("r2", { kind: "screenshot", windowId: "w" });
    await Promise.all([waitStarted("r1"), waitStarted("r2")]);
    await readHeld(2);
    const blockedWrite = run("w1", { kind: "click", windowId: "w", x: 1, y: 1 });
    await Promise.resolve();
    expect(started.has("w1")).toBe(false);
    await client.request("test.releaseReads");
    await expect(read1).resolves.toMatchObject({ width: 10 });
    await expect(read2).resolves.toMatchObject({ width: 10 });
    await waitStarted("w1");
    await clickHeld(1);
    await client.request("test.releaseClicks");
    await expect(blockedWrite).resolves.toMatchObject({ method: "click" });
    const firstWrite = run("a", { kind: "click", windowId: "w2", x: 1, y: 1 });
    await waitStarted("a");
    await clickHeld(2);
    const secondWrite = run("b", { kind: "click", windowId: "w2", x: 2, y: 2 });
    const otherWrite = run("c", { kind: "click", windowId: "w3", x: 3, y: 3 });
    await waitStarted("c");
    await clickHeld(3);
    await Promise.resolve();
    expect(started.has("b")).toBe(false);
    await client.request("test.releaseClicks");
    await expect(firstWrite).resolves.toMatchObject({ method: "click" });
    await expect(otherWrite).resolves.toMatchObject({ method: "click" });
    await waitStarted("b");
    await clickHeld(4);
    await client.request("test.releaseClicks");
    await expect(secondWrite).resolves.toMatchObject({ method: "click" });
    await client.close();
  });
  it("routes native window commands through app approval and a prior foreground grant without stealing focus", async () => {
    const identity = { windowNumber: "w", pid: 10, processStart: 5 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      let focused = "w";
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { id: "w", app: "Fixture", title: "Doc", pid: 10, focused: focused === "w", identity: ${JSON.stringify(identity)} },
          { id: "other", app: "Other", title: "Notes", pid: 20, focused: focused === "other", identity: { windowNumber: "other", pid: 20, processStart: 6 } },
        ];
        if (m.method === "test.focus") { focused = m.params.id; result = null; }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raiseCount") result = methods.filter((method) => method === "raiseWindow").length;
        if (m.method === "menus.select" || m.method === "raiseWindow" || m.method === "control.grant") result = { method: m.method, params: m.params };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let confirmations = 0;
    const approvals: Array<Record<string, unknown>> = [];
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => {
        confirmations += 1;
        return true;
      },
      confirmNative: async () => {
        throw new Error("Menu writes must not ask for native approval");
      },
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async (target) => {
        approvals.push({ ...target });
        return true;
      },
    });
    const run = (threadId: string, action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    try {
      await expect(
        run("t", {
          kind: "native",
          command: { op: "menu", windowId: "w", path: ["File", "Save"] },
        }),
      ).rejects.toMatchObject({ code: "control-required" });
      expect(approvals[0]).toMatchObject({
        windowId: "w",
        app: "Fixture",
        pid: 10,
        processStart: 5,
      });
      expect(confirmations).toBe(0);
      await run("t", { kind: "foreground", windowId: "w", reason: "Use the menu" });
      await expect(
        run("t", {
          kind: "native",
          command: { op: "menu", windowId: "w", path: ["File", "Save"] },
        }),
      ).resolves.toMatchObject({
        method: "menus.select",
        params: { windowId: "w", path: ["File", "Save"], deliveryMode: "foreground" },
      });
      expect(confirmations).toBe(1);
      await client.request("test.focus", { id: "other" });
      await executor.threadEvent("t", "completed");
      expect(await client.request("test.raiseCount")).toBe(1);
      const methods = await client.request<string[]>("test.methods");
      expect(methods.filter((method) => method === "control.grant")).toHaveLength(1);
      expect(methods.lastIndexOf("control.revoke")).toBeGreaterThan(
        methods.lastIndexOf("menus.select"),
      );
      expect(methods.slice(methods.lastIndexOf("menus.select"))).not.toContain("raiseWindow");
      await expect(
        run("t2", {
          kind: "native",
          command: { op: "menu", windowId: "w", path: ["File", "Save"] },
        }),
      ).rejects.toMatchObject({ code: "control-required" });
    } finally {
      await client.close();
    }
  });
  it("injects native confirmation and stops a cancelled native command before its side effect", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const captures = [];
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        let result = null;
        if (m.method === "capture") { captures.push(m.params.target); result = { mimeType: "image/png", width: 4, height: 3, data: "fixture" }; }
        if (m.method === "test.captures") result = captures;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const details: string[] = [];
    const signals: Array<AbortSignal | undefined> = [];
    let mode: "decline" | "pending" | "allow" = "decline";
    let pending: { promise: Promise<boolean>; resolve: (value: boolean) => void } | undefined;
    let confirming!: () => void;
    const confirmStarted = new Promise<void>((resolve) => {
      confirming = resolve;
    });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => false,
      confirmNative: async (detail, signal) => {
        details.push(detail);
        signals.push(signal);
        if (mode === "decline") return false;
        if (mode === "allow") return true;
        const gate = Promise.withResolvers<boolean>();
        pending = gate;
        confirming();
        return gate.promise;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    try {
      await expect(
        executor.execute({
          threadId: "t",
          threadTitle: "Thread",
          agent: "Agent",
          action: { kind: "native", command: { op: "display_capture", displayId: "7" } },
        }),
      ).rejects.toMatchObject({ code: "declined" });
      expect(details[0]).toContain("display 7");
      await expect(client.request("test.captures")).resolves.toEqual([]);
      mode = "pending";
      const cancelled = executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "native", command: { op: "display_capture", displayId: "7" } },
      });
      await confirmStarted;
      executor.cancelThread("t");
      await expect(cancelled).rejects.toMatchObject({ code: "cancelled" });
      expect(signals.at(-1)?.aborted).toBe(true);
      pending!.resolve(true);
      await Promise.resolve();
      await expect(client.request("test.captures")).resolves.toEqual([]);
      mode = "allow";
      const result = await executor.execute({
        threadId: "t2",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "native", command: { op: "display_capture", displayId: "7" } },
      });
      expect(result).toMatchObject({ width: 4, height: 3 });
      await expect(client.request("test.captures")).resolves.toEqual(["display:7"]);
    } finally {
      await client.close();
    }
  });
  it("allows safe macOS AX writes to a different unfocused app while the user types", async () => {
    const target = {
      id: "w",
      app: "Fixture",
      title: "Doc",
      pid: 10,
      identity: { windowNumber: "w", pid: 10, processStart: 5 },
    };
    const other = {
      id: "o",
      app: "Typing",
      title: "Notes",
      pid: 20,
      identity: { windowNumber: "o", pid: 20, processStart: 6 },
    };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      let focusedPid = 20;
      const field = { ref: "e1", role: "AXTextField", nativeRole: "AXTextField", value: "before" };
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { ...${JSON.stringify(target)}, focused: focusedPid === 10 },
          { ...${JSON.stringify(other)}, focused: focusedPid === 20 },
        ];
        if (m.method === "test.focus") { focusedPid = m.params.pid; result = null; }
        if (m.method === "ax.query") result = [field];
        if (m.method === "ax.node") result = field;
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      confirmForeground: async () => {
        throw new Error("Background AX writes must not request foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async () => true,
      userIdleMs: () => 0,
      wait: async () => {},
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "uiTree", windowId: "w" });
      await expect(
        run({ kind: "element", ref: "e1", action: "setValue", value: "after" }),
      ).resolves.toBeNull();
      const allowed = await client.request<string[]>("test.methods");
      expect(allowed.filter((method) => method === "ax.setValue")).toHaveLength(1);
      expect(allowed).not.toContain("control.grant");
      expect(allowed).not.toContain("raiseWindow");
      await client.request("test.focus", { pid: 10 });
      await expect(
        run({ kind: "element", ref: "e1", action: "setValue", value: "blocked" }),
      ).rejects.toMatchObject({ code: "background-unavailable" });
      const blocked = await client.request<string[]>("test.methods");
      expect(blocked.filter((method) => method === "ax.setValue")).toHaveLength(1);
      expect(blocked).not.toContain("control.grant");
    } finally {
      await client.close();
    }
  });
  it("hands focus back on foreground release only while target and previous window stay unchanged", async () => {
    const target = {
      id: "w",
      app: "Fixture",
      title: "Doc",
      pid: 10,
      identity: { windowNumber: "w", pid: 10, processStart: 5 },
    };
    const previous = {
      id: "p",
      app: "Prev",
      title: "Old",
      pid: 30,
      identity: { windowNumber: "p", pid: 30, processStart: 7 },
    };
    const other = {
      id: "o",
      app: "Other",
      title: "Notes",
      pid: 40,
      identity: { windowNumber: "o", pid: 40, processStart: 9 },
    };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      const raises = [];
      let focused = "p";
      let previousStart = 7;
      const target = ${JSON.stringify(target)};
      const previous = ${JSON.stringify(previous)};
      const other = ${JSON.stringify(other)};
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { ...previous, identity: { ...previous.identity, processStart: previousStart }, focused: focused === "p" },
          { ...target, focused: focused === "w" },
          { ...other, focused: focused === "o" },
        ];
        if (m.method === "raiseWindow") { focused = m.params.windowId; raises.push({ method: m.method, params: m.params }); result = { method: m.method, params: m.params }; }
        if (m.method === "control.grant") result = { method: m.method, params: m.params };
        if (m.method === "test.focus") { focused = m.params.id; result = null; }
        if (m.method === "test.changePrevious") { previousStart = 99; result = null; }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raises") result = raises;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async () => true,
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
      await executor.threadEvent("t", "completed");
      const methods = await client.request<string[]>("test.methods");
      const raisedWindows =
        await client.request<Array<{ params: { windowId: string } }>>("test.raises");
      expect(raisedWindows.map((entry) => entry.params.windowId)).toEqual(["w", "p"]);
      expect(methods.lastIndexOf("control.revoke")).toBeGreaterThan(
        methods.lastIndexOf("raiseWindow"),
      );
      expect(methods.lastIndexOf("raiseWindow")).toBeGreaterThan(methods.lastIndexOf("windows"));

      await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
      await client.request("test.focus", { id: "o" });
      await executor.threadEvent("t", "completed");
      expect(
        (await client.request<Array<{ params: { windowId: string } }>>("test.raises")).map(
          (entry) => entry.params.windowId,
        ),
      ).toEqual(["w", "p", "w"]);

      await client.request("test.focus", { id: "p" });
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
      await client.request("test.changePrevious");
      await executor.threadEvent("t", "completed");
      expect(
        (await client.request<Array<{ params: { windowId: string } }>>("test.raises")).map(
          (entry) => entry.params.windowId,
        ),
      ).toEqual(["w", "p", "w", "w"]);
    } finally {
      await client.close();
    }
  });
  it("blocks an active-user macOS AX write if target focus moves before dispatch", async () => {
    const target = {
      id: "w",
      app: "Fixture",
      title: "Doc",
      pid: 10,
      identity: { windowNumber: "w", pid: 10, processStart: 5 },
    };
    const other = {
      id: "o",
      app: "Typing",
      title: "Notes",
      pid: 20,
      identity: { windowNumber: "o", pid: 20, processStart: 6 },
    };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      let focusedPid = 20;
      const field = { ref: "e1", role: "AXTextField", nativeRole: "AXTextField", value: "before" };
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { ...${JSON.stringify(target)}, focused: focusedPid === 10 },
          { ...${JSON.stringify(other)}, focused: focusedPid === 20 },
        ];
        if (m.method === "ax.query") result = [field];
        if (m.method === "ax.node") result = field;
        if (m.method === "test.focus") { focusedPid = m.params.pid; result = null; }
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    let approvals = 0;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      confirmForeground: async () => {
        throw new Error("Background AX writes must not request foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
      authorizeTarget: async () => {
        approvals += 1;
        if (approvals === 2) await client.request("test.focus", { pid: 10 });
        return true;
      },
      userIdleMs: () => 0,
      wait: async () => {},
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "uiTree", windowId: "w" });
      await expect(
        run({ kind: "element", ref: "e1", action: "setValue", value: "blocked" }),
      ).rejects.toMatchObject({ code: "user-intervened" });
      const methods = await client.request<string[]>("test.methods");
      expect(methods).not.toContain("ax.setValue");
      expect(methods).not.toContain("control.grant");
    } finally {
      await client.close();
    }
  });
  it("blocks foreground element and workflow input after target focus moves away", async () => {
    const identity = { app: "Fixture", title: "Doc", pid: 10, processStart: 5 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      let focused = "w";
      const target = { id: "w", ...${JSON.stringify(identity)}, identity: { windowNumber: "w", pid: 10, processStart: 5 }, focused: true };
      const other = { id: "o", app: "Other", title: "Notes", pid: 20, identity: { windowNumber: "o", pid: 20, processStart: 6 }, focused: false };
      const node = { ref: "e1", title: "Enabled", role: "AXCheckBox", enabled: true, value: "0" };
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { ...target, focused: focused === "w" },
          { ...other, focused: focused === "o" },
        ];
        if (m.method === "ax.query") result = [node];
        if (m.method === "ax.node") result = node;
        if (m.method === "control.grant") result = { method: m.method, params: m.params };
        if (m.method === "raiseWindow") { focused = m.params.windowId; result = { method: m.method, params: m.params }; }
        if (m.method === "test.focus") { focused = m.params.id; result = null; }
        if (m.method === "test.methods") result = methods;
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "darwin",
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "uiTree", windowId: "w" });
      await run({ kind: "foreground", windowId: "w", reason: "Use controls" });
      await client.request("test.focus", { id: "o" });
      await expect(
        run({ kind: "element", ref: "e1", action: "press", delivery: "foreground" }),
      ).rejects.toMatchObject({ code: "control-required" });
      expect(
        await run({
          kind: "workflow",
          windowId: "w",
          identity,
          delivery: "foreground",
          steps: [{ kind: "set_checkbox", title: "Enabled", checked: true }],
        }),
      ).toMatchObject({ status: "blocked", completed: 0, failure: { code: "control-required" } });
      const methods = await client.request<string[]>("test.methods");
      expect(methods).not.toContain("ax.perform");
      expect(methods.filter((method) => method === "raiseWindow")).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
  it("serializes native writes per target while different targets proceed", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const held = [];
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "capabilities") {
          write(m.id, { input: true, deliveryModes: ["background"], backgroundWindowInput: true, inputPermission: "granted", screenLocked: false });
          return;
        }
        if (m.method === "moveMouse") {
          held.push({ target: m.params.target, release: () => write(m.id, { method: "moveMouse", params: m.params }) });
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.moveHeld" }) + "\\n");
          return;
        }
        if (m.method === "test.releaseMoves") {
          for (const item of held.splice(0)) item.release();
          write(m.id, null);
          return;
        }
        write(m.id, null);
      });
    `);
    const moveHeld = engineEvents(client, "test.moveHeld");
    const started = new Set<string>();
    const waiters = new Map<string, () => void>();
    const waitStarted = (threadId: string) =>
      started.has(threadId)
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.set(threadId, resolve);
          });
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      confirmForeground: async () => true,
      showOperation: (input) => {
        if (input.threadId === "" || started.has(input.threadId)) return;
        started.add(input.threadId);
        waiters.get(input.threadId)?.();
        waiters.delete(input.threadId);
      },
      refreshState: async () => state(),
    });
    const run = (threadId: string, windowId: string, x: number) =>
      executor.execute({
        threadId,
        threadTitle: "Thread",
        agent: "Agent",
        action: {
          kind: "native",
          command: { op: "move", windowId, x, y: 2, frameId: "f", delivery: "background" },
        },
      });
    const first = run("a", "w1", 1);
    await waitStarted("a");
    await moveHeld(1);
    const blocked = run("b", "w1", 2);
    const other = run("c", "w2", 3);
    await waitStarted("c");
    await moveHeld(2);
    await Promise.resolve();
    expect(started.has("b")).toBe(false);
    await client.request("test.releaseMoves");
    await expect(first).resolves.toMatchObject({ method: "moveMouse" });
    await expect(other).resolves.toMatchObject({ method: "moveMouse" });
    await waitStarted("b");
    await moveHeld(3);
    await client.request("test.releaseMoves");
    await expect(blocked).resolves.toMatchObject({ method: "moveMouse" });
    await client.close();
  });
  it("reports real pointer, selected bounds, foreground, preview and takeover state", async () => {
    const identity = { app: "Fixture", title: "Doc", pid: 10, processStart: 123 };
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [];
      const node = { ref: "e1", title: "Field", role: "AXTextField", nativeRole: "AXTextField", enabled: true, value: "before", bounds: { x: 150, y: 75, width: 100, height: 50 } };
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        if (m.method === "test.methods") return write(m.id, methods);
        if (m.method === "windows") return write(m.id, [{ id: "w", ...${JSON.stringify(identity)}, identity: { processStart: 123 }, bounds: { x: 100, y: 50, width: 200, height: 100 }, focused: true, icon: "data:image/png;base64,ico" }]);
        if (m.method === "capture") return write(m.id, { mimeType: "image/png", width: 200, height: 100, frameId: "f1", data: "frame" });
        if (m.method === "captureRegion") return write(m.id, { mimeType: "image/png", width: 200, height: 100, data: "preview" });
        if (m.method === "click") return write(m.id, { method: "click", params: m.params });
        if (m.method === "ax.snapshot") return write(m.id, { complete: true, truncated: false, text: "Fixture" });
        if (m.method === "ax.query") return write(m.id, [node]);
        if (m.method === "ax.node") return write(m.id, node);
        if (m.method === "ax.setValue") { node.value = m.params.value; return write(m.id, null); }
        if (m.method === "control.grant" || m.method === "raiseWindow") return write(m.id, { method: m.method });
        write(m.id, null);
      });
    `);
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (threadId: string, action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    try {
      const result = await run("t", {
        kind: "workflow",
        windowId: "w",
        identity,
        steps: [{ kind: "set_text", title: "Field", from: "before", value: "after" }],
      });
      expect(result).toMatchObject({ status: "completed", completed: 1 });
      expect(await executor.panel("t", false)).toMatchObject({
        mode: "active",
        owner: "Agent",
        windowId: "w",
        app: "Fixture",
        title: "Doc",
        icon: "data:image/png;base64,ico",
        bounds: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
        point: { x: 0.5, y: 0.5, kind: "select" },
        foreground: false,
        receipt: { status: "completed", completed: 1, total: 1, uncertain: false },
      });
      await run("t", { kind: "screenshot", windowId: "w" });
      await run("t", { kind: "click", windowId: "w", x: 150, y: 75, frameId: "f1" });
      const clicked = await executor.panel("t", false);
      expect(clicked).toMatchObject({
        point: { x: 0.75, y: 0.75, kind: "click" },
        bounds: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      });
      expect(await executor.panel("t", true)).toMatchObject({
        image: "data:image/png;base64,preview",
      });
      const other = await executor.panel("other", true);
      expect(other).toMatchObject({
        threadId: "other",
        mode: "active",
        owner: null,
        foreground: false,
      });
      expect(other).not.toHaveProperty("image");
      expect(other).not.toHaveProperty("windowId");
      await run("t", { kind: "foreground", windowId: "w", reason: "Use keys" });
      expect(await executor.panel("t", false)).toMatchObject({ foreground: true });
      await executor.controlPanel("t", { kind: "takeover" });
      expect(await executor.panel("t", true)).toMatchObject({
        mode: "user",
        owner: null,
        foreground: false,
      });
      const methods = await client.request<string[]>("test.methods");
      expect(methods).toContain("control.revoke");
      expect(methods.filter((method) => method === "captureRegion")).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
  it("aborts takeover between two writes, redacts receipts and abandons the token", async () => {
    const { client } = await twoWriteEngine();
    const queryHeld = engineEvents(client, "test.queryHeld");
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => {
        throw new Error("Unexpected foreground");
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const action = {
      kind: "workflow",
      windowId: "w",
      identity: { app: "Fixture", title: "Local form", pid: 10, processStart: 123 },
      steps: [
        { kind: "set_text", title: "First", from: "before", value: "secret one" },
        { kind: "set_text", title: "Second", from: "before", value: "secret two" },
      ],
    } as const;
    const run = (value: typeof action | (typeof action & { resumeToken: string })) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action: value });
    try {
      const running = run(action);
      await queryHeld(1);
      await executor.controlPanel("t", { kind: "takeover" });
      await client.request("test.releaseQuery");
      expect(await running).toMatchObject({
        status: "blocked",
        completed: 1,
        failure: { code: "user-intervened" },
      });
      const calls = await client.request<string[]>("test.calls");
      expect(calls.filter((method) => method === "ax.setValue")).toHaveLength(1);
      const panel = await executor.panel("t", false);
      expect(panel.receipt).toMatchObject({ status: "blocked", completed: 1, total: 2 });
      const token = panel.receipt?.resumeId;
      expect(token).toBeDefined();
      expect(JSON.stringify(panel.receipt)).not.toMatch(/secret|First|Second|Fixture/);
      await executor.controlPanel("t", { kind: "abandon" });
      expect((await executor.panel("t", false)).receipt).toBeUndefined();
      await executor.controlPanel("t", { kind: "resume" });
      await expect(run({ ...action, resumeToken: token! })).rejects.toMatchObject({
        code: "stale-ref",
      });
    } finally {
      await client.close();
    }
  });
  it("suspends before the next write and requires fresh permission after resume", async () => {
    const { client } = await twoWriteEngine();
    const queryHeld = engineEvents(client, "test.queryHeld");
    const approvals: Array<Record<string, unknown>> = [];
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async (target) => {
        approvals.push({ ...target });
        return true;
      },
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const action = {
      kind: "workflow",
      windowId: "w",
      identity: { app: "Fixture", title: "Local form", pid: 10, processStart: 123 },
      steps: [
        { kind: "set_text", title: "First", from: "before", value: "after one" },
        { kind: "set_text", title: "Second", from: "before", value: "after two" },
      ],
    } as const;
    try {
      const running = executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action,
      });
      await queryHeld(1);
      await executor.controlPanel("t", { kind: "pause" });
      expect(
        (await client.request<string[]>("test.calls")).filter((m) => m === "ax.setValue"),
      ).toHaveLength(1);
      expect(approvals).toHaveLength(1);
      await client.request("test.releaseQuery");
      await executor.controlPanel("t", { kind: "resume" });
      expect(await running).toMatchObject({ status: "completed", completed: 2 });
      expect(approvals).toHaveLength(2);
      expect(approvals[1]).toMatchObject({ resumeWorkflow: true, write: true });
      expect(await client.request<string[]>("test.values")).toEqual(["after one", "after two"]);
    } finally {
      await client.close();
    }
  });
  it("rechecks the second field after pause and resume before writing", async () => {
    const { client } = await twoWriteEngine();
    const queryHeld = engineEvents(client, "test.queryHeld");
    const approvals: Array<Record<string, unknown>> = [];
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async (target) => {
        approvals.push({ ...target });
        return true;
      },
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const action = {
      kind: "workflow",
      windowId: "w",
      identity: { app: "Fixture", title: "Local form", pid: 10, processStart: 123 },
      steps: [
        { kind: "set_text", title: "First", from: "before", value: "after one" },
        { kind: "set_text", title: "Second", from: "before", value: "after two" },
      ],
    } as const;
    try {
      const running = executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action,
      });
      await queryHeld(1);
      await executor.controlPanel("t", { kind: "pause" });
      await client.request("test.releaseQuery");
      await client.request("test.edit", { value: "user change" });
      await executor.controlPanel("t", { kind: "resume" });
      expect(await running).toMatchObject({
        status: "blocked",
        completed: 1,
        failure: { code: "stale-ref" },
      });
      expect(approvals).toHaveLength(2);
      expect(approvals[1]).toMatchObject({ resumeWorkflow: true, write: true });
      expect(
        (await client.request<string[]>("test.calls")).filter((m) => m === "ax.setValue"),
      ).toHaveLength(1);
      expect(await client.request<string[]>("test.values")).toEqual(["after one"]);
    } finally {
      await client.close();
    }
  });
  it("refuses stale identity and timed-out input after resume", async () => {
    const { client } = await twoWriteEngine();
    const queryHeld = engineEvents(client, "test.queryHeld");
    let clock = 0;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      now: () => clock,
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const action = {
      kind: "workflow",
      windowId: "w",
      identity: { app: "Fixture", title: "Local form", pid: 10, processStart: 123 },
      steps: [
        { kind: "set_text", title: "First", from: "before", value: "after one" },
        { kind: "set_text", title: "Second", from: "before", value: "after two" },
      ],
    } as const;
    try {
      const stale = executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action,
      });
      await queryHeld(1);
      await executor.controlPanel("t", { kind: "pause" });
      await client.request("test.swap");
      await client.request("test.releaseQuery");
      await executor.controlPanel("t", { kind: "resume" });
      expect(await stale).toMatchObject({
        status: "blocked",
        failure: { code: "stale-ref" },
      });
      expect(
        (await client.request<string[]>("test.calls")).filter((m) => m === "ax.setValue"),
      ).toHaveLength(1);
    } finally {
      await client.close();
    }
    const second = await twoWriteEngine();
    const secondHeld = engineEvents(second.client, "test.queryHeld");
    const timedExecutor = new ComputerExecutor(second.client, "resume", {
      platform: "linux",
      now: () => clock,
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    try {
      const running = timedExecutor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action,
      });
      await secondHeld(1);
      await timedExecutor.controlPanel("t", { kind: "pause" });
      clock = 50_000;
      await second.client.request("test.releaseQuery");
      await timedExecutor.controlPanel("t", { kind: "resume" });
      expect(await running).toMatchObject({ status: "blocked", failure: { code: "timeout" } });
      expect(
        (await second.client.request<string[]>("test.calls")).filter((m) => m === "ax.setValue"),
      ).toHaveLength(1);
    } finally {
      await second.client.close();
    }
  });
  it("discards stale preview replies after control changes or identity swaps", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      let processStart = 123, held = null;
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", line => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        if (m.method === "windows") return write(m.id, [{ id: "w", app: "Fixture", title: "Doc", pid: 10, identity: { processStart } }]);
        if (m.method === "capture") return write(m.id, { mimeType: "image/png", width: 200, height: 100, frameId: "f1", data: "frame" });
        if (m.method === "test.swap") { processStart = 124; return write(m.id, null); }
        if (m.method === "test.releaseCapture") { const release = held; held = null; release?.(); return write(m.id, null); }
        if (m.method === "captureRegion") {
          held = () => write(m.id, { mimeType: "image/png", width: 200, height: 100, data: "preview" });
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "test.captureHeld" }) + "\\n");
          return;
        }
        write(m.id, null);
      });
    `);
    const captureHeld = engineEvents(client, "test.captureHeld");
    const executor = new ComputerExecutor(client, "resume", {
      state: () => state(),
      authorizeTarget: async () => true,
      confirmForeground: async () => true,
      showOperation: () => {},
      refreshState: async () => state(),
    });
    try {
      await executor.execute({
        threadId: "t",
        threadTitle: "Thread",
        agent: "Agent",
        action: { kind: "screenshot", windowId: "w" },
      });
      const first = executor.panel("t", true);
      await captureHeld(1);
      await executor.controlPanel("t", { kind: "pause" });
      await client.request("test.releaseCapture");
      expect((await first).image).toBeUndefined();
      await executor.controlPanel("t", { kind: "resume" });
      const second = executor.panel("t", true);
      await captureHeld(2);
      await client.request("test.swap");
      await client.request("test.releaseCapture");
      expect((await second).image).toBeUndefined();
    } finally {
      await client.close();
    }
  });
  it("combines foreground with app approval and reuses only a focused grant for the same process", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [], raises = [];
      let focused = "o", wStart = 123;
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const windowsList = () => [
        { id: "w", app: "Fixture", title: "Doc", pid: 10, focused: focused === "w", identity: { windowNumber: "w", pid: 10, processStart: wStart } },
        { id: "o", app: "Other", title: "Notes", pid: 20, focused: focused === "o", identity: { windowNumber: "o", pid: 20, processStart: 9 } },
      ];
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = windowsList();
        if (m.method === "control.grant" || m.method === "raiseWindow" || m.method === "typeText")
          result = { method: m.method, params: m.params };
        if (m.method === "raiseWindow") { focused = m.params.windowId; raises.push(m.params.windowId); }
        if (m.method === "test.focus") { focused = m.params.id; result = null; }
        if (m.method === "test.processStart") { wStart = m.params.value; result = null; }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raises") result = raises;
        write(m.id, result);
      });
    `);
    const prompts: Array<{ foreground: boolean; reason?: string }> = [];
    const approvals = createComputerAppApprovals(async (target) => {
      prompts.push({
        foreground: target.foreground !== undefined,
        ...(target.foreground ? { reason: target.foreground.reason } : {}),
      });
      return true;
    });
    let separate = 0;
    const operations: string[] = [];
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: approvals.authorize,
      confirmForeground: async () => {
        separate += 1;
        return true;
      },
      showOperation: ({ state, step }) => operations.push(`${state}:${step}`),
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"], threadId = "t") =>
      executor.execute({ threadId, threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
      expect(prompts).toEqual([{ foreground: true, reason: "Needs keys" }]);
      expect(separate).toBe(0);
      expect(operations.some((entry) => entry.startsWith("waiting-confirmation"))).toBe(false);
      expect(await client.request("test.raises")).toEqual(["w"]);
      await expect(
        run({ kind: "foreground", windowId: "w", reason: "Needs keys again" }),
      ).resolves.toMatchObject({ foreground: true, raised: false });
      await run({ kind: "type", windowId: "w", text: "x", delivery: "foreground" });
      expect(prompts).toHaveLength(1);
      expect(separate).toBe(0);
      expect(await client.request("test.raises")).toEqual(["w"]);
      await client.request("test.focus", { id: "o" });
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys after focus loss" });
      expect(prompts).toHaveLength(1);
      expect(separate).toBe(1);
      expect(operations.some((entry) => entry.startsWith("waiting-confirmation"))).toBe(true);
      expect(await client.request("test.raises")).toEqual(["w", "w"]);
      await client.request("test.processStart", { value: 456 });
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys in new process" });
      expect(prompts).toEqual([
        { foreground: true, reason: "Needs keys" },
        { foreground: true, reason: "Needs keys in new process" },
      ]);
      expect(separate).toBe(1);
      expect(await client.request("test.raises")).toEqual(["w", "w", "w"]);
      expect(
        (await client.request<string[]>("test.methods")).filter(
          (method) => method === "control.grant",
        ),
      ).toHaveLength(3);
      await expect(
        run({ kind: "foreground", windowId: "w", reason: "Other owner" }, "t2"),
      ).rejects.toMatchObject({ code: "busy" });
      expect(prompts).toHaveLength(2);
      await executor.threadEvent("t", "completed");
      await run({ kind: "foreground", windowId: "w", reason: "New owner" }, "t2");
      expect(prompts).toEqual([
        { foreground: true, reason: "Needs keys" },
        { foreground: true, reason: "Needs keys in new process" },
        { foreground: true, reason: "New owner" },
      ]);
      expect(await client.request("test.raises")).toEqual(["w", "w", "w", "w"]);
    } finally {
      await client.close();
    }
  });
  it("honors a once grant per request and renews combined foreground approval after focus loss, pause, stop, revoke and denial", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [], raises = [];
      let focused = "o";
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      const windowsList = () => [
        { id: "w", app: "Fixture", title: "Doc", pid: 10, focused: focused === "w", identity: { windowNumber: "w", pid: 10, processStart: 123 } },
        { id: "o", app: "Other", title: "Notes", pid: 20, focused: focused === "o", identity: { windowNumber: "o", pid: 20, processStart: 9 } },
      ];
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = windowsList();
        if (m.method === "control.grant" || m.method === "raiseWindow")
          result = { method: m.method, params: m.params };
        if (m.method === "raiseWindow") { focused = m.params.windowId; raises.push(m.params.windowId); }
        if (m.method === "test.focus") { focused = m.params.id; result = null; }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raises") result = raises;
        write(m.id, result);
      });
    `);
    let decision: ComputerAppDecision = "once";
    let appPrompts = 0;
    let combinedPrompts = 0;
    const approvals = createComputerAppApprovals(async (target) => {
      appPrompts += 1;
      if (target.foreground) combinedPrompts += 1;
      return decision;
    });
    let separate = 0;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: approvals.authorize,
      confirmForeground: async () => {
        separate += 1;
        return true;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    const raisedW = async () =>
      (await client.request<string[]>("test.raises")).filter((windowId) => windowId === "w").length;
    try {
      await run({ kind: "foreground", windowId: "w", reason: "First" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 1,
        combinedPrompts: 1,
        separate: 0,
        raised: 1,
      });
      await run({ kind: "foreground", windowId: "w", reason: "First again" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 2,
        combinedPrompts: 1,
        separate: 0,
        raised: 1,
      });
      await client.request("test.focus", { id: "o" });
      await run({ kind: "foreground", windowId: "w", reason: "Second" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 3,
        combinedPrompts: 2,
        separate: 0,
        raised: 2,
      });
      await executor.controlPanel("t", { kind: "pause" });
      expect(await executor.panel("t", false)).toMatchObject({ foreground: false });
      await executor.controlPanel("t", { kind: "resume" });
      await run({ kind: "foreground", windowId: "w", reason: "After pause" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 4,
        combinedPrompts: 3,
        separate: 0,
        raised: 3,
      });
      await executor.stop();
      expect(await executor.panel("t", false)).toMatchObject({ foreground: false });
      await executor.resume();
      await run({ kind: "foreground", windowId: "w", reason: "After stop" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 5,
        combinedPrompts: 4,
        separate: 0,
        raised: 4,
      });
      await executor.controlPanel("t", { kind: "revoke", pid: 10, processStart: 123 });
      expect(await executor.panel("t", false)).toMatchObject({ foreground: false });
      await run({ kind: "foreground", windowId: "w", reason: "After revoke" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 6,
        combinedPrompts: 5,
        separate: 0,
        raised: 5,
      });
      decision = false;
      await client.request("test.focus", { id: "o" });
      await expect(
        run({ kind: "foreground", windowId: "w", reason: "Denied" }),
      ).rejects.toMatchObject({ code: "declined" });
      expect({ appPrompts, combinedPrompts, separate, raised: await raisedW() }).toEqual({
        appPrompts: 7,
        combinedPrompts: 6,
        separate: 0,
        raised: 5,
      });
      expect(
        (await client.request<string[]>("test.methods")).filter(
          (method) => method === "control.grant",
        ),
      ).toHaveLength(5);
    } finally {
      await client.close();
    }
  });
  it("keeps a separate foreground prompt when app access is already cached", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [], raises = [];
      let focused = "w";
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { id: "w", app: "Fixture", title: "Doc", pid: 10, focused: focused === "w", identity: { windowNumber: "w", pid: 10, processStart: 123 } },
        ];
        if (m.method === "capture") result = { mimeType: "image/png", width: 10, height: 10, frameId: "f", data: "x" };
        if (m.method === "control.grant" || m.method === "raiseWindow") result = { method: m.method, params: m.params };
        if (m.method === "raiseWindow") { focused = m.params.windowId; raises.push(m.params.windowId); }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raises") result = raises;
        write(m.id, result);
      });
    `);
    let appPrompts = 0;
    let combinedPrompts = 0;
    const approvals = createComputerAppApprovals(async (target) => {
      appPrompts += 1;
      if (target.foreground) combinedPrompts += 1;
      return true;
    });
    const authorizeInputs: boolean[] = [];
    let separate = 0;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: async (target) => {
        authorizeInputs.push(target.foreground !== undefined);
        return approvals.authorize(target);
      },
      confirmForeground: async () => {
        separate += 1;
        return true;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (action: Parameters<ComputerExecutor["execute"]>[0]["action"]) =>
      executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action });
    try {
      await run({ kind: "screenshot", windowId: "w" });
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys" });
      expect(authorizeInputs).toEqual([false, true]);
      expect({ appPrompts, combinedPrompts, separate }).toEqual({
        appPrompts: 1,
        combinedPrompts: 0,
        separate: 1,
      });
      expect(await client.request("test.raises")).toEqual(["w"]);
      expect(
        (await client.request<string[]>("test.methods")).filter(
          (method) => method === "control.grant",
        ),
      ).toHaveLength(1);
      approvals.restrict("t", 10, 123, "observe");
      await executor.controlPanel("t", { kind: "observe", pid: 10, processStart: 123 });
      expect(await executor.panel("t", false)).toMatchObject({ foreground: false });
      await expect(
        run({ kind: "foreground", windowId: "w", reason: "Needs keys after downgrade" }),
      ).rejects.toMatchObject({ code: "declined" });
      expect(authorizeInputs).toEqual([false, true, true]);
      expect({ appPrompts, combinedPrompts, separate }).toEqual({
        appPrompts: 1,
        combinedPrompts: 0,
        separate: 1,
      });
      expect(await client.request("test.raises")).toEqual(["w"]);
      expect(
        (await client.request<string[]>("test.methods")).filter(
          (method) => method === "control.grant",
        ),
      ).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
  it("ignores a late combined foreground approval after cancellation", async () => {
    const client = await fakeEngine(`
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const methods = [], raises = [];
      let focused = "o";
      const write = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return;
        methods.push(m.method);
        let result = null;
        if (m.method === "windows") result = [
          { id: "w", app: "Fixture", title: "Doc", pid: 10, focused: focused === "w", identity: { windowNumber: "w", pid: 10, processStart: 123 } },
        ];
        if (m.method === "control.grant" || m.method === "raiseWindow") result = { method: m.method, params: m.params };
        if (m.method === "raiseWindow") { focused = m.params.windowId; raises.push(m.params.windowId); }
        if (m.method === "test.methods") result = methods;
        if (m.method === "test.raises") result = raises;
        write(m.id, result);
      });
    `);
    const gate = Promise.withResolvers<ComputerAppDecision>();
    const promptReady = Promise.withResolvers<void>();
    let appPrompts = 0;
    let lateApproved: (() => void) | undefined;
    const approvals = createComputerAppApprovals(async (target) => {
      appPrompts += 1;
      if (appPrompts === 1) {
        lateApproved = target.foreground?.approved;
        promptReady.resolve();
        return gate.promise;
      }
      return true;
    });
    let separate = 0;
    const executor = new ComputerExecutor(client, "resume", {
      platform: "linux",
      state: () => state(),
      authorizeTarget: approvals.authorize,
      confirmForeground: async () => {
        separate += 1;
        return true;
      },
      showOperation: () => {},
      refreshState: async () => state(),
    });
    const run = (
      action: Parameters<ComputerExecutor["execute"]>[0]["action"],
      signal?: AbortSignal,
    ) => executor.execute({ threadId: "t", threadTitle: "Thread", agent: "Agent", action }, signal);
    try {
      const controller = new AbortController();
      const pending = run(
        { kind: "foreground", windowId: "w", reason: "Needs keys" },
        controller.signal,
      );
      await promptReady.promise;
      expect(lateApproved).toBeDefined();
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: "cancelled" });
      lateApproved?.();
      gate.resolve(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(separate).toBe(0);
      expect(await client.request("test.raises")).toEqual([]);
      expect(await client.request<string[]>("test.methods")).not.toContain("control.grant");
      await run({ kind: "foreground", windowId: "w", reason: "Needs keys again" });
      expect(appPrompts).toBe(2);
      expect(separate).toBe(0);
      expect(await client.request("test.raises")).toEqual(["w"]);
      expect(
        (await client.request<string[]>("test.methods")).filter(
          (method) => method === "control.grant",
        ),
      ).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
});
