import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import type * as NodeOS from "node:os";
import { hostPressureWarningKinds } from "@t3tools/contracts";
import * as AgentScope from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as Config from "../config.ts";
import * as HostResources from "./HostResources.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";
import * as WindowsFixedDrives from "./windowsFixedDrives.ts";

// An 8-CPU host; every cpus() call advances each CPU by 100 ms at `host.busy` utilization.
const host = vi.hoisted(() => ({
  busy: 0,
  reads: 0,
  load: 0,
  disk: { bavail: 512 * 1024 * 1024, blocks: 1024 * 1024 * 1024, bsize: 512 },
  worktreesDisk: null as { bavail: number; blocks: number; bsize: number } | null,
  disksByPath: {} as Record<string, { bavail: number; blocks: number; bsize: number }>,
  hungStatfsPaths: new Set<string>(),
  deferredStatfs: new Map<string, () => void>(),
  onStatfsStart: null as ((path: string) => void) | null,
  realPaths: {} as Record<string, string | null>,
  hangRealPath: false,
  realpathCalls: 0,
  hangStatfs: false,
  statfsCalls: 0,
}));
const statfs = (path: string) => {
  host.statfsCalls++;
  if (host.hangStatfs) return new Promise<never>(() => {});
  if (host.disksByPath[path]) return Promise.resolve(host.disksByPath[path]);
  const disk = path.endsWith("/worktrees") && host.worktreesDisk ? host.worktreesDisk : host.disk;
  return Promise.resolve({ ...disk });
};
const layerHost = Layer.effect(HostResources.HostResources, HostResources.make(statfs));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    totalmem: () => 4 * 1024 ** 3,
    loadavg: () => [host.load, host.load, host.load],
    availableParallelism: () => 8,
    cpus: () => {
      const elapsed = 100 * host.reads++;
      const times = {
        user: elapsed * host.busy,
        nice: 0,
        sys: 0,
        idle: elapsed * (1 - host.busy),
        irq: 0,
      };
      return Array.from({ length: 8 }, () => ({ model: "test", speed: 1, times }));
    },
  };
});
const setup = (busy = 0) => {
  host.busy = busy;
  host.reads = 0;
  host.load = 0;
  host.disk = { bavail: 512 * 1024 * 1024, blocks: 1024 * 1024 * 1024, bsize: 512 };
  host.worktreesDisk = null;
  host.disksByPath = {};
  host.hungStatfsPaths = new Set();
  host.deferredStatfs = new Map();
  host.onStatfsStart = null;
  host.realPaths = {};
  host.hangRealPath = false;
  host.realpathCalls = 0;
  host.hangStatfs = false;
  host.statfsCalls = 0;
};

const layerConfig = Config.layerTest(process.cwd(), { prefix: "host-resources-" }).pipe(
  Layer.provide(NodeServices.layer),
);

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const cgroup = "/sys/fs/cgroup/t3.slice/server.scope";
const unlimitedCgroup = {
  "/proc/self/cgroup": ["0::/t3.slice/server.scope\n"],
  "/proc/meminfo": [`MemTotal: ${4 * 1024 * 1024} kB\nMemAvailable: ${2 * 1024 * 1024} kB\n`],
  [`${cgroup}/cpu.max`]: ["max 100000\n"],
  [`${cgroup}/cpu.stat`]: ["usage_usec 5000000\n"],
  [`${cgroup}/memory.max`]: ["max\n"],
  [`${cgroup}/memory.current`]: [`${600 * MiB}\n`],
  [`${cgroup}/memory.stat`]: [`anon ${450 * MiB}\ninactive_file ${100 * MiB}\n`],
};

// Each path serves its values in order and repeats the last one.
const linuxHost = (files: Record<string, ReadonlyArray<string>>) => {
  const reads = new Map<string, number>();
  return layerHost.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: (path) => {
            const values = files[path];
            if (!values) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              );
            }
            const index = reads.get(path) ?? 0;
            reads.set(path, index + 1);
            return Effect.succeed(values[Math.min(index, values.length - 1)]!);
          },
        }),
        Layer.succeed(HostProcess.Platform, "linux"),
        NativeTelemetryClient.layerTest(),
        layerConfig,
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("HostResources spawned on linux")),
        ),
      ),
    ),
  );
};

const read = Effect.gen(function* () {
  const host = yield* HostResources.HostResources;
  const fiber = yield* Effect.forkChild(host.read);
  yield* TestClock.adjust("200 millis");
  return yield* Fiber.join(fiber);
});

describe("HostResources.layer", () => {
  it.effect("reports the CPU quota and usage of the server's cgroup", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      // One CPU of quota, 150 ms of it used during the 200 ms sample.
      assert.strictEqual(snapshot.cpuCount, 1);
      assert.strictEqual(snapshot.cpuUtilization, 0.75);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["100000 100000\n"],
          [`${cgroup}/cpu.stat`]: [
            "usage_usec 5000000\nuser_usec 4000000\nsystem_usec 1000000\n",
            "usage_usec 5150000\nuser_usec 4100000\nsystem_usec 1050000\n",
          ],
        }),
      ),
    ),
  );

  it.effect("reports memory against the server cgroup's memory.max", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.totalMemoryBytes, GiB);
      // 600 MiB charged, of which 100 MiB is reclaimable page cache.
      assert.strictEqual(snapshot.availableMemoryBytes, GiB - 500 * MiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
        }),
      ),
    ),
  );

  it.effect("keeps host memory when agents run in a slice outside the server's capped cgroup", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      // memory.max caps only the server; agents use the host's memory beside it.
      assert.strictEqual(snapshot.totalMemoryBytes, 4 * GiB);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
        }).pipe(
          Layer.provide(
            Layer.succeed(AgentScope.AgentScope, {
              ...AgentScope.AgentScope.defaultValue(),
              controlGroups: Effect.succeed({ slice: "/t3-agents.slice", scopes: [] }),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("counts a busy host against an idle, quota-limited server cgroup", () =>
    Effect.gen(function* () {
      // Agents in sibling cgroups keep the host 90% busy; the server's own cgroup is idle.
      setup(0.9);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 2);
      // Only 0.8 of 8 host CPUs are free, which is 60% of the 2-CPU quota in use.
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.6, 1e-9);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["200000 100000\n"],
        }),
      ),
    ),
  );

  it.effect("samples the CPUs the server is pinned to by id, not by os.cpus() index", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 1);
      assert.strictEqual(snapshot.cpuUtilization, 1);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/status": ["Name:\tnode\nCpus_allowed_list:\t4\n"],
          // CPU 1 is offline; the server's CPU 4 is saturated, everything else is idle.
          "/proc/stat": [0, 100].map((elapsed) =>
            [0, 2, 3, 4, 5, 6, 7]
              .map((id) =>
                id === 4
                  ? `cpu${id} ${elapsed} 0 0 0 0 0 0 0`
                  : `cpu${id} 0 0 0 ${elapsed} 0 0 0 0`,
              )
              .join("\n"),
          ),
        }),
      ),
    ),
  );

  it.effect("keeps host memory when the cgroup's memory.current is unreadable", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.totalMemoryBytes, 4 * GiB);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
          [`${cgroup}/memory.current`]: [""],
        }),
      ),
    ),
  );

  it.effect(
    "runs Windows PowerShell by absolute system path when native drive discovery is unavailable",
    () =>
      Effect.gen(function* () {
        setup();
        const commands: Array<string> = [];
        const winLayer = layerHost.pipe(
          Layer.provide(
            Layer.mergeAll(
              FileSystem.layerNoop({}),
              Layer.succeed(HostProcess.Platform, "win32"),
              Layer.succeed(HostProcess.Environment, { SystemRoot: "D:\\WinSys" }),
              Layer.succeed(WindowsFixedDrives.NativeModulePath, null),
              NativeTelemetryClient.layerTest(),
              layerConfig,
              Layer.succeed(
                ChildProcessSpawner.ChildProcessSpawner,
                ChildProcessSpawner.make((command) => {
                  if (command._tag === "StandardCommand") commands.push(command.command);
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "NotFound",
                      module: "ChildProcess",
                      method: "spawn",
                    }),
                  );
                }),
              ),
            ),
          ),
        );
        yield* read.pipe(Effect.provide(winLayer));
        expect(commands).toEqual([
          String.raw`D:\WinSys\System32\WindowsPowerShell\v1.0\powershell.exe`,
        ]);
      }),
  );

  it.effect("discovers Windows fixed drives via native worker without spawning PowerShell", () =>
    Effect.gen(function* () {
      setup();
      const config = yield* Config.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "win-fixed-drives-" });
      const fakeKoffiPath = `${dir}/fake-koffi.cjs`;
      yield* fs.writeFileString(
        fakeKoffiPath,
        `
module.exports = {
  out: (type) => type,
  pointer: (type) => type,
  load() {
    return {
      func(_cc, name) {
        if (name === "GetLogicalDrives") return () => (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5);
        if (name === "GetDriveTypeW") return (root) => (root === "E:\\\\" ? 2 : 3);
        if (name === "GetVolumeInformationW") {
          return (root, buf) => {
            if (root === "F:\\\\") return 0;
            const label = root === "C:\\\\" ? "System" : "";
            buf.write(label + "\\0", 0, "utf16le");
            return 1;
          };
        }
        throw new Error("Unexpected Win32 call: " + name);
      },
    };
  },
};
`,
      );
      host.disksByPath["C:\\"] = { bavail: 100, blocks: 500, bsize: 1024 };
      host.disksByPath["D:\\"] = { bavail: 200, blocks: 1000, bsize: 1024 };
      const commands: Array<string> = [];
      const winLayer = layerHost.pipe(
        Layer.provide(
          Layer.mergeAll(
            FileSystem.layerNoop({}),
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.Environment, { SystemRoot: "C:\\Windows" }),
            Layer.succeed(WindowsFixedDrives.NativeModulePath, fakeKoffiPath),
            Layer.succeed(WindowsFixedDrives.NativeWorkerGate, { inFlight: false }),
            NativeTelemetryClient.layerTest(),
            Layer.succeed(Config.ServerConfig, {
              ...config,
              baseDir: "C:\\cox-state",
              worktreesDir: "C:\\cox-state\\worktrees",
            }),
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                if (command._tag === "StandardCommand") commands.push(command.command);
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "ChildProcess",
                    method: "spawn",
                  }),
                );
              }),
            ),
          ),
        ),
      );
      const snapshot = yield* read.pipe(Effect.provide(winLayer));
      expect(commands).toEqual([]);
      expect(snapshot.disks).toEqual([
        {
          mount: "C:\\",
          label: "System",
          freeBytes: 100 * 1024,
          totalBytes: 500 * 1024,
          isT3Storage: true,
        },
        { mount: "D:\\", freeBytes: 200 * 1024, totalBytes: 1000 * 1024 },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(layerConfig, NodeServices.layer))),
  );

  it.effect("keeps host values when the cgroup has no limits", () =>
    Effect.gen(function* () {
      setup(0.25);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 8);
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.25, 1e-9);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(Effect.provide(linuxHost(unlimitedCgroup))),
  );

  it.effect("falls back to host load when the cgroup's cpu.stat is unreadable", () =>
    Effect.gen(function* () {
      setup(0.9);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 2);
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.6, 1e-9);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["200000 100000\n"],
          [`${cgroup}/cpu.stat`]: [""],
        }),
      ),
    ),
  );
});

const quiet: HostResources.PressureSample = {
  memorySome: 0,
  memoryFull: 0,
  agentsMemoryFull: 0,
  memoryAvailableShare: 0.6,
  darwinMemoryLevel: null,
  cpuSome: 0,
  ioFull: 0,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: 500 * GiB,
  diskTotalBytes: 1000 * GiB,
};
const unread: HostResources.PressureSample = {
  memorySome: null,
  memoryFull: null,
  agentsMemoryFull: null,
  memoryAvailableShare: null,
  darwinMemoryLevel: null,
  cpuSome: null,
  ioFull: null,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
};
const levels = (overrides: Partial<HostResources.PressureLevels>) => ({
  ...HostResources.CALM,
  ...overrides,
});

describe("pressure levels", () => {
  it("reads PSI averages", () => {
    const text =
      "some avg10=12.50 avg60=3.10 avg300=0.80 total=1\nfull avg10=4.00 avg60=1.00 avg300=0.10 total=1\n";
    expect(HostResources.psiAverage(text, "some", "avg10")).toBe(12.5);
    expect(HostResources.psiAverage(text, "full", "avg60")).toBe(1);
    expect(HostResources.psiAverage("", "full", "avg10")).toBeNull();
  });

  it("keeps small agents listed while rounding large ones coarsely", () => {
    expect(HostResources.roundCoarsely(27_648_000)).toBe(28 * MiB);
    expect(HostResources.roundCoarsely(3_200 * MiB + 1)).toBe(3_328 * MiB);
    expect(HostResources.roundCoarsely(0)).toBe(0);
  });

  it("keeps a listed agent's small CPU use above zero cores and drops idle agents", () => {
    const agents = [
      { threadId: null, agent: "codex", memoryBytes: 900 * MiB, cpuCores: 3.2 },
      { threadId: null, agent: "preview-browser", memoryBytes: 400 * MiB, cpuCores: 0.3 },
      { threadId: null, agent: "claude", memoryBytes: 300 * MiB, cpuCores: 0.2 },
    ];
    expect(HostResources.heaviestAgents(agents, "cpu").map((agent) => agent.agent)).toEqual([
      "codex",
      "preview-browser",
    ]);
    expect(HostResources.heaviestAgents(agents, "cpu").map((agent) => agent.cpuCores)).toEqual([
      3, 0.5,
    ]);
    expect(HostResources.heaviestAgents(agents, "memory").map((agent) => agent.agent)).toEqual([
      "codex",
      "preview-browser",
      "claude",
    ]);
  });

  it("ranks agents by exact size, so close ones cannot push out the largest", () => {
    // All four round to 3,328 MiB; the largest comes last.
    const agents = [3_201, 3_202, 3_203, 3_204].map((size) => ({
      threadId: null,
      agent: `agent-${size}`,
      memoryBytes: size * MiB,
      cpuCores: 5_000 - size,
    }));
    expect(HostResources.heaviestAgents(agents, "memory").map((agent) => agent.agent)).toEqual([
      "agent-3204",
      "agent-3203",
      "agent-3202",
    ]);
    expect(HostResources.heaviestAgents(agents, "cpu").map((agent) => agent.agent)).toEqual([
      "agent-3201",
      "agent-3202",
      "agent-3203",
    ]);
  });

  it.each([
    { name: "a quiet host", previous: {}, sample: quiet, expected: {} },
    {
      name: "throttled agents, as in the 4 h freeze",
      previous: {},
      sample: { ...quiet, memorySome: 30, memoryFull: 3, agentsMemoryFull: 85 },
      expected: { memory: "severe" },
    },
    {
      name: "brief memory stalls",
      previous: {},
      sample: { ...quiet, memorySome: 12, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "severe memory pressure easing but not gone",
      previous: { memory: "severe" },
      sample: { ...quiet, memoryFull: 5, memoryAvailableShare: 0.05 },
      expected: { memory: "severe" },
    },
    {
      name: "severe memory pressure easing to stalls",
      previous: { memory: "severe" },
      sample: { ...quiet, memoryFull: 1, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "elevated memory pressure fading below its entry threshold",
      previous: { memory: "elevated" },
      sample: { ...quiet, memorySome: 5, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "elevated memory pressure gone",
      previous: { memory: "elevated" },
      sample: { ...quiet, memorySome: 1, memoryAvailableShare: 0.05 },
      expected: {},
    },
    {
      name: "macOS critical memory pressure",
      previous: {},
      sample: { ...unread, darwinMemoryLevel: 4 },
      expected: { memory: "severe" },
    },
    {
      name: "a busy CPU whose work rarely waits",
      previous: {},
      sample: { ...quiet, cpuSome: 10 },
      expected: {},
    },
    {
      name: "work waiting for a CPU most of the last minute",
      previous: {},
      sample: { ...quiet, cpuSome: 70 },
      expected: { cpu: "severe" },
    },
    {
      name: "a load average three times the CPUs, without PSI",
      previous: {},
      sample: { ...unread, loadPerCpu: 3.2, cpuIdle: 0.02 },
      expected: { cpu: "severe" },
    },
    {
      name: "a load average three times the CPUs while they sit mostly idle",
      previous: {},
      sample: { ...unread, loadPerCpu: 3.2, cpuIdle: 0.85 },
      expected: {},
    },
    {
      name: "an overload easing while the CPUs stay busy",
      previous: { cpu: "severe" },
      sample: { ...unread, loadPerCpu: 1.3, cpuIdle: 0.2 },
      expected: { cpu: "severe" },
    },
    {
      name: "an overload whose CPUs went mostly idle, as on macOS under memory pressure",
      previous: { cpu: "severe" },
      sample: { ...unread, loadPerCpu: 1.2, cpuIdle: 0.85 },
      expected: {},
    },
    {
      name: "storage stalling every task",
      previous: {},
      sample: { ...quiet, ioFull: 12 },
      expected: { io: "elevated" },
    },
    {
      name: "a disk under 20 GiB free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 15 * GiB },
      expected: { disk: "elevated" },
    },
    {
      name: "a disk under 5 GiB free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 4 * GiB },
      expected: { disk: "severe" },
    },
    {
      name: "a nearly full disk just back above its threshold",
      previous: { disk: "severe" },
      sample: { ...quiet, diskFreeBytes: 6 * GiB },
      expected: { disk: "severe" },
    },
    {
      name: "a small disk judged by its share free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 12 * GiB, diskTotalBytes: 100 * GiB },
      expected: { disk: "elevated" },
    },
    {
      name: "a sample where nothing could be read",
      previous: { memory: "severe", cpu: "elevated", io: "elevated", disk: "severe" },
      sample: unread,
      expected: { memory: "severe", cpu: "elevated", io: "elevated", disk: "severe" },
    },
  ] as const)("reads $name", ({ previous, sample, expected }) => {
    expect(HostResources.nextPressureLevels(levels(previous), sample)).toEqual(levels(expected));
  });

  it("does not say memory is slowing agents while only a job outside T3 stalls at its own limit", () => {
    // Host-wide `full` tracks one cgroup throttled at its own limit while the agents never wait.
    const sample = { ...quiet, memorySome: 35, memoryFull: 33, agentsMemoryFull: 0 };
    expect(HostResources.nextPressureLevels(levels({}), sample).memory).not.toBe("severe");
  });

  it("stops blaming memory once the agents recover while a job outside T3 keeps stalling", () => {
    const outside = { ...quiet, memorySome: 35, memoryFull: 33, memoryAvailableShare: 0.18 };
    let current = HostResources.nextPressureLevels(levels({}), {
      ...outside,
      agentsMemoryFull: 25,
    });
    expect(current.memory).toBe("severe");
    for (let sample = 0; sample < 3; sample++) {
      current = HostResources.nextPressureLevels(current, outside);
    }
    expect(current.memory).toBe("none");
  });
});

describe("HostResources pressure on Linux", () => {
  const scope = "/agents/owned/t3code-claude-0123abcd.scope";
  const pressured = (overrides: Record<string, ReadonlyArray<string>>) =>
    linuxHost({
      "/proc/pressure/memory": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
      "/proc/pressure/cpu": ["some avg10=90.00 avg60=75.00\nfull avg10=0.00 avg60=0.00\n"],
      "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
      "/sys/fs/cgroup/agents/memory.pressure": ["some avg10=0.00\nfull avg10=0.00\n"],
      [`/sys/fs/cgroup${scope}/memory.current`]: [`${900 * MiB}\n`],
      [`/sys/fs/cgroup${scope}/cpu.stat`]: ["usage_usec 0\n", "usage_usec 15000000\n"],
      ...overrides,
    }).pipe(
      Layer.provide(
        Layer.succeed(AgentScope.AgentScope, {
          ...AgentScope.AgentScope.defaultValue(),
          controlGroups: Effect.succeed({
            slice: "/agents",
            scopes: [{ path: scope, threadId: "thread-1", agent: "claude" }],
          }),
        }),
      ),
    );

  const readPressure = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild((yield* HostResources.HostResources).readPressure);
    yield* TestClock.adjust("200 millis");
    return yield* Fiber.join(fiber);
  });

  it.effect("names the agents using the most CPU while work waits for one", () =>
    Effect.gen(function* () {
      setup(1);
      const hostResources = yield* HostResources.HostResources;
      const samples = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("5200 millis");
      const [first, second] = yield* Fiber.join(samples);
      expect(first).toMatchObject({ cpu: "severe", memory: "none", disk: "none" });
      // One reading cannot tell CPU use; the next one, 15 s of CPU in 5 s, can.
      expect(first?.heaviestAgents).toEqual([]);
      expect(second?.heaviestAgents).toEqual([
        { threadId: "thread-1", agent: "claude", memoryBytes: 960 * MiB, cpuCores: 3 },
      ]);
    }).pipe(Effect.provide(pressured({}))),
  );

  it.effect.each([
    { name: "an unrelated quota", at: null, expected: "none" },
    { name: "its own quota", at: cgroup, expected: "severe" },
    { name: "an ancestor quota", at: "/sys/fs/cgroup/t3.slice", expected: "severe" },
  ] as const)("grades CPU PSI while waiting on $name", ({ at, expected }) =>
    Effect.gen(function* () {
      setup(0.05);
      const service = yield* HostResources.HostResources;
      const first = yield* Effect.forkChild(service.readPressure);
      yield* TestClock.adjust("200 millis");
      expect((yield* Fiber.join(first)).cpu).toBe(expected);
      yield* TestClock.adjust("5 seconds");
      expect((yield* service.readPressure).cpu).toBe(expected);
    }).pipe(
      Effect.provide(
        pressured({
          ...unlimitedCgroup,
          ...(at === null
            ? {}
            : {
                [`${at}/cpu.max`]: ["200000 100000\n"],
                [`${at}/cpu.stat`]: [
                  "usage_usec 0\n",
                  "usage_usec 400000\n",
                  "usage_usec 10400000\n",
                ],
              }),
        }),
      ),
    ),
  );

  it.effect("keeps an episode timestamp until pressure clears or sampling pauses", () =>
    Effect.gen(function* () {
      setup();
      const roomy = host.disk;
      const full = { ...roomy, bavail: 3 * 1024 * 1024 * 2 };
      const service = yield* HostResources.HostResources;
      host.disk = full;
      yield* TestClock.adjust("5 seconds");
      expect((yield* service.readPressure).severeSince?.disk).toBe(5_000);
      yield* TestClock.adjust("5 seconds");
      expect((yield* service.readPressure).severeSince?.disk).toBe(5_000);
      host.disk = roomy;
      yield* TestClock.adjust("5 seconds");
      expect((yield* service.readPressure).severeSince?.disk).toBeUndefined();
      host.disk = full;
      yield* TestClock.adjust("5 seconds");
      expect((yield* service.readPressure).severeSince?.disk).toBe(20_000);
      yield* TestClock.adjust("1 minute");
      expect((yield* service.readPressure).severeSince?.disk).toBe(80_000);
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("reports low memory for stalled agents only when they are close to a limit", () =>
    Effect.gen(function* () {
      expect((yield* readPressure).memory).toBe("none");
      expect((yield* readPressure).memory).toBe("severe");
      // Room in the agents slice, but not under its parent's tighter cap.
      expect((yield* readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/meminfo": ["MemTotal: 120000000 kB\nMemAvailable: 88000000 kB\n"],
          "/sys/fs/cgroup/agents/memory.pressure": ["full avg10=24.76\n"],
          "/sys/fs/cgroup/agents/memory.high": [`${100 * GiB}\n`],
          "/sys/fs/cgroup/agents/memory.max": [`${110 * GiB}\n`],
          "/sys/fs/cgroup/agents/memory.current": [`${99 * GiB}\n`],
          "/sys/fs/cgroup/agents/memory.stat": [
            `inactive_file ${75 * GiB}\n`,
            `inactive_file ${GiB}\n`,
            `inactive_file ${75 * GiB}\n`,
          ],
          "/sys/fs/cgroup/memory.high": ["max\n", "max\n", `${36 * GiB}\n`],
          "/sys/fs/cgroup/memory.current": [`${35 * GiB}\n`],
        }),
      ),
    ),
  );

  it.effect("leaves reclaimable file cache and slab out of an agent's memory", () =>
    Effect.gen(function* () {
      const pressure = yield* readPressure;
      expect(pressure.memory).toBe("severe");
      expect(pressure.heaviestAgents).toHaveLength(1);
      expect(pressure.heaviestAgents[0]?.memoryBytes).toBeLessThan(GiB);
    }).pipe(
      Effect.provide(
        pressured({
          "/sys/fs/cgroup/agents/memory.pressure": ["full avg10=60.00\n"],
          [`/sys/fs/cgroup${scope}/memory.current`]: [`${4500 * MiB}\n`],
          [`/sys/fs/cgroup${scope}/memory.stat`]: [
            `anon ${180 * MiB}\ninactive_file ${3900 * MiB}\nslab_reclaimable ${370 * MiB}\n`,
          ],
        }),
      ),
    ),
  );

  it.effect("keeps an agent's own memory when its cache shrinks between the two reads", () =>
    Effect.gen(function* () {
      const pressure = yield* readPressure;
      expect(pressure.heaviestAgents).toMatchObject([{ memoryBytes: 640 * MiB }]);
    }).pipe(
      Effect.provide(
        pressured({
          "/sys/fs/cgroup/agents/memory.pressure": ["full avg10=60.00\n"],
          [`/sys/fs/cgroup${scope}/memory.current`]: [`${700 * MiB}\n`],
          [`/sys/fs/cgroup${scope}/memory.stat`]: [`anon ${640 * MiB}\nactive_file ${2 * GiB}\n`],
        }),
      ),
    ),
  );

  // Host I/O PSI counts threads parked on io_uring as stalled while the disk is idle.
  it.effect("grades the agents' I/O pressure, not the host's", () =>
    Effect.gen(function* () {
      setup();
      expect((yield* (yield* HostResources.HostResources).readPressure).io).toBe("none");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=66.00 avg60=67.00\nfull avg10=63.00 avg60=61.00\n"],
          "/sys/fs/cgroup/agents/io.pressure": ["some avg10=0.00\nfull avg10=0.00\n"],
        }),
      ),
    ),
  );

  // Docker without systemd: no agents slice, and /proc/pressure is the whole host's.
  it.effect("grades a container's own memory and I/O pressure, not the host's", () =>
    Effect.gen(function* () {
      setup();
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ memory: "none", io: "none" });
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/\n"],
          "/proc/pressure/memory": ["some avg10=4.70 avg60=4.00\nfull avg10=2.80 avg60=2.40\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=66.00 avg60=67.00\nfull avg10=63.00 avg60=61.00\n"],
          "/sys/fs/cgroup/io.pressure": [
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          ],
          "/sys/fs/cgroup/memory.pressure": [
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          ],
          "/sys/fs/cgroup/memory.max": [`${192 * GiB}\n`],
          "/sys/fs/cgroup/memory.current": [`${18 * GiB}\n`],
        }),
      ),
    ),
  );

  // WSL2 without systemd: no agents slice, the server in the root cgroup, and host PSI rising
  // for a job outside T3 while most memory is available.
  it.effect("does not report low memory from host PSI while most memory is available", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("none");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/\n"],
          "/proc/pressure/memory": ["some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 28311552 kB\nMemAvailable: 22020096 kB\n"],
          "/sys/fs/cgroup/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
        }),
      ),
    ),
  );

  // Native Linux systemd service without an agents slice or cgroup memory cap: transient service
  // memory PSI spikes must still check host MemAvailable.
  it.effect("does not report low memory for an unconstrained systemd service with free RAM", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("none");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 37748736 kB\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["max\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.high": ["max\n"],
          "/sys/fs/cgroup/system.slice/memory.max": ["max\n"],
          "/sys/fs/cgroup/system.slice/memory.high": ["max\n"],
        }),
      ),
    ),
  );

  it.effect("still reports low memory when an ancestor cgroup memory limit is nearly full", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 37748736 kB\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["max\n"],
          "/sys/fs/cgroup/system.slice/memory.max": [`${8 * GiB}\n`],
          "/sys/fs/cgroup/system.slice/memory.current": [`${8000 * MiB}\n`],
          "/sys/fs/cgroup/system.slice/memory.stat": [`inactive_file ${100 * MiB}\n`],
        }),
      ),
    ),
  );

  it.effect("reports low memory for an unconstrained systemd service when host RAM is low", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 3145728 kB\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["max\n"],
          "/sys/fs/cgroup/system.slice/memory.max": ["max\n"],
        }),
      ),
    ),
  );

  it.effect(
    "does not report low memory for a memory-capped container whose usage is reclaimable cache",
    () =>
      Effect.gen(function* () {
        expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("none");
      }).pipe(
        Effect.provide(
          linuxHost({
            "/proc/self/cgroup": ["0::/\n"],
            "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 37748736 kB\n"],
            "/sys/fs/cgroup/memory.pressure": [
              "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
            ],
            "/sys/fs/cgroup/memory.max": [`${8 * GiB}\n`],
            "/sys/fs/cgroup/memory.current": [`${8000 * MiB}\n`],
            "/sys/fs/cgroup/memory.stat": [`inactive_file ${5 * GiB}\n`],
          }),
        ),
      ),
  );

  it.effect("reports low memory for a container near memory.max even when host RAM is free", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 50331648 kB\n"],
          "/sys/fs/cgroup/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/memory.max": [`${4 * GiB}\n`],
          "/sys/fs/cgroup/memory.current": [`${3950 * MiB}\n`],
          "/sys/fs/cgroup/memory.stat": [`inactive_file ${100 * MiB}\n`],
        }),
      ),
    ),
  );

  it.effect("reports low memory when a capped cgroup cannot read memory.current", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 50331648 kB\n"],
          "/sys/fs/cgroup/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/memory.max": [`${4 * GiB}\n`],
        }),
      ),
    ),
  );

  it.effect(
    "does not report low memory on a hybrid cgroup systemd service without an agents slice when RAM is free",
    () =>
      Effect.gen(function* () {
        expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("none");
      }).pipe(
        Effect.provide(
          linuxHost({
            "/proc/self/mountinfo": [
              [
                "30 29 0:26 / /sys/fs/cgroup/memory rw,relatime - cgroup cgroup rw,memory",
                "31 29 0:27 / /sys/fs/cgroup/unified rw,relatime - cgroup2 cgroup2 rw,nsdelegate",
              ].join("\n"),
            ],
            "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
            "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 37748736 kB\n"],
            "/sys/fs/cgroup/unified/system.slice/t3code.service/memory.pressure": [
              "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
            ],
          }),
        ),
      ),
  );

  it.effect("reports low memory when memory.high is exceeded even if memory.max is unlimited", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 50331648 kB\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["max\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.high": [`${4 * GiB}\n`],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.current": [`${4300 * MiB}\n`],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.stat": [`inactive_file 0\n`],
        }),
      ),
    ),
  );

  it.effect("reports low memory when memory.max is 0", () =>
    Effect.gen(function* () {
      expect((yield* (yield* HostResources.HostResources).readPressure).memory).toBe("severe");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/meminfo": ["MemTotal: 62914560 kB\nMemAvailable: 50331648 kB\n"],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
            "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
          ],
          "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["0\n"],
        }),
      ),
    ),
  );

  it.effect(
    "clears severe memory pressure once host RAM recovers even while PSI avg10 decays",
    () =>
      Effect.gen(function* () {
        const hostResources = yield* HostResources.HostResources;
        const samples = yield* Stream.take(hostResources.pressure, 2).pipe(
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* TestClock.adjust("5 seconds");
        const [first, second] = yield* Fiber.join(samples);
        expect(first?.memory).toBe("severe");
        expect(second?.memory).toBe("none");
      }).pipe(
        Effect.provide(
          linuxHost({
            "/proc/self/cgroup": ["0::/system.slice/t3code.service\n"],
            "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
            "/proc/meminfo": [
              "MemTotal: 62914560 kB\nMemAvailable: 3145728 kB\n",
              "MemTotal: 62914560 kB\nMemAvailable: 37748736 kB\n",
            ],
            "/sys/fs/cgroup/system.slice/t3code.service/memory.pressure": [
              "some avg10=14.00 avg60=6.40\nfull avg10=11.70 avg60=6.30\n",
              "some avg10=8.00 avg60=6.40\nfull avg10=6.00 avg60=6.30\n",
            ],
            "/sys/fs/cgroup/system.slice/t3code.service/memory.max": ["max\n"],
          }),
        ),
      ),
  );

  // systemd's hybrid layout mounts cgroup v2, and so the slice's PSI, beside the v1 controllers.
  it.effect("grades the agents' memory pressure, not the host's, on a hybrid cgroup host", () =>
    Effect.gen(function* () {
      expect((yield* readPressure).memory).toBe("none");
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/mountinfo": [
            [
              "30 29 0:26 / /sys/fs/cgroup/memory rw,relatime - cgroup cgroup rw,memory",
              "31 29 0:27 / /sys/fs/cgroup/unified rw,relatime - cgroup2 cgroup2 rw,nsdelegate",
            ].join("\n"),
          ],
          "/proc/meminfo": ["MemTotal: 130000000 kB\nMemAvailable: 88000000 kB\n"],
          "/proc/pressure/memory": ["some avg10=42.13 avg60=30.03\nfull avg10=5.69 avg60=5.97\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/sys/fs/cgroup/unified/agents/memory.pressure": ["some avg10=0.00\nfull avg10=0.00\n"],
        }).pipe(
          Layer.provide(
            Layer.succeed(AgentScope.AgentScope, {
              ...AgentScope.AgentScope.defaultValue(),
              controlGroups: Effect.succeed({ slice: "/agents", scopes: [] }),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("reports a nearly full disk with its free space", () =>
    Effect.gen(function* () {
      setup();
      host.disk = { bavail: 3 * 1024 * 1024 * 2, blocks: 1024 * 1024 * 1024, bsize: 512 };
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 3 * GiB });
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("warns about a small volume that is nearly full beside a large roomy one", () =>
    Effect.gen(function* () {
      setup();
      // 1 GiB of 10 GiB is only elevated; 2 GiB of 1 TiB is severe.
      host.disk = { bavail: 2 * 1024 * 1024, blocks: 20 * 1024 * 1024, bsize: 512 };
      host.worktreesDisk = { bavail: 4 * 1024 * 1024, blocks: 2048 * 1024 * 1024, bsize: 512 };
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 2 * GiB });
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("keeps one statfs in flight per directory while a mount hangs", () =>
    Effect.gen(function* () {
      setup();
      host.hangStatfs = true;
      const hostResources = yield* HostResources.HostResources;
      for (let sample = 0; sample < 3; sample++) {
        const fiber = yield* Effect.forkChild(hostResources.readPressure);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(fiber);
      }
      // The data and worktree directories, once each.
      expect(host.statfsCalls).toBe(2);
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("keeps agent-slice memory pressure while host memory PSI is unreadable", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      let pressure = yield* hostResources.readPressure;
      for (let sample = 0; sample < 7; sample++) pressure = yield* hostResources.readPressure;
      expect(pressure.memory).toBe("severe");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/memory": [""],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/sys/fs/cgroup/agents/memory.pressure": ["some avg10=90.00\nfull avg10=85.00\n"],
        }),
      ),
    ),
  );

  it.effect("reads I/O pressure from the container's own cgroup, not the host's", () =>
    Effect.gen(function* () {
      setup();
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure.io).toBe("none");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=60.00 avg60=55.00\nfull avg10=60.00 avg60=55.00\n"],
          "/sys/fs/cgroup/io.pressure": [
            "some avg10=5.00 avg60=4.50\nfull avg10=4.00 avg60=4.50\n",
          ],
        }),
      ),
    ),
  );
});

const answersOnce = (level: number) => {
  let answered = false;
  return Effect.sync(() => {
    if (answered) return null;
    answered = true;
    return level;
  });
};

const layerDarwin = (monitor: Partial<NativeTelemetryClient.NativeTelemetryClient["Service"]>) =>
  layerHost.pipe(
    Layer.provide(
      Layer.mergeAll(
        NativeTelemetryClient.layerTest(monitor),
        Layer.succeed(HostProcess.Platform, "darwin"),
        FileSystem.layerNoop({}),
        layerConfig,
        // Under pressure a new process may never start, so sampling must not spawn one.
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("sampling spawned a process")),
        ),
      ),
    ),
  );

describe("HostResources pressure on macOS", () => {
  it.effect("keeps critical pressure visible but only warns above 8 GiB across the app", () => {
    let bytes = 2 * GiB;
    return Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const samples = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("5 seconds");
      const pressures = yield* Fiber.join(samples);
      expect(pressures.map((p) => p.memory)).toEqual(["severe", "severe"]);
      expect(pressures.map(hostPressureWarningKinds)).toEqual([[], ["memory"]]);
    }).pipe(
      Effect.provide(
        layerDarwin({
          memoryPressureLevel: Effect.succeed(4),
          processFootprints: Effect.sync(() => [
            { pid: 1, ppid: 0, name: "desktop", footprintBytes: bytes++ },
            { pid: 2, ppid: 1, name: "agent", footprintBytes: 6 * GiB },
          ]),
        }),
      ),
    );
  });

  it.effect("reads the level from the running sidecar instead of spawning sysctl", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const [first] = yield* Stream.take(hostResources.pressure, 1).pipe(Stream.runCollect);
      expect(first?.memory).toBe("severe");
      const later = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      // The sidecar stops answering: the warning must not outlive the pressure.
      yield* TestClock.adjust("30 seconds");
      expect((yield* Fiber.join(later)).map((pressure) => pressure.memory)).toEqual([
        "severe",
        "none",
      ]);
    }).pipe(Effect.provide(layerDarwin({ memoryPressureLevel: answersOnce(4) }))),
  );

  it.effect("reads a high load average as overload only while the CPUs are busy", () =>
    Effect.gen(function* () {
      setup(0.15);
      host.load = 32;
      const hostResources = yield* HostResources.HostResources;
      yield* hostResources.readPressure;
      expect((yield* hostResources.readPressure).cpu).toBe("none");
      host.busy = 0.98;
      yield* hostResources.readPressure;
      expect((yield* hostResources.readPressure).cpu).toBe("severe");
    }).pipe(Effect.provide(layerDarwin({ memoryPressureLevel: Effect.succeed(1) }))),
  );
});

describe("Linux WSL drive mounts", () => {
  const mountinfo = (lines: ReadonlyArray<string>) => lines.join("\n");

  it("marks WSL 9p Windows drives and drvfs mounts as WSL drives", () => {
    const output = mountinfo([
      "67 48 252:4 / /work rw,noatime - xfs /dev/mapper/vg-work rw",
      "440 48 0:70 / /windows/c rw,noatime - 9p drvfs rw,aname=drvfs;path=C:\\;symlinkroot=/windows/",
      "441 48 0:71 / /mnt/c rw,noatime - 9p drvfs rw,aname=drvfs;path=C:\\;symlinkroot=/windows/",
      "442 48 0:72 / /mnt/d rw,noatime - drvfs drvfs rw,aname=drvfs;path=D:\\",
    ]);
    expect(HostResources.parseLinuxMounts(output, [])).toEqual([
      { mount: "/work", isT3Storage: false },
      { mount: "/windows/c", isT3Storage: false, isWslDrive: true },
      { mount: "/mnt/c", isT3Storage: false, isWslDrive: true },
      { mount: "/mnt/d", isT3Storage: false, isWslDrive: true },
    ]);
  });

  it("keeps ordinary Linux storage mounts without the WSL flag", () => {
    const output = mountinfo([
      "67 48 252:4 / /work rw,noatime - xfs /dev/mapper/vg-work rw",
      "68 48 252:5 / /mnt/data rw,relatime - ext4 /dev/sdb1 rw",
    ]);
    expect(HostResources.parseLinuxMounts(output, [])).toEqual([
      { mount: "/work", isT3Storage: false },
      { mount: "/mnt/data", isT3Storage: false },
    ]);
  });
});
