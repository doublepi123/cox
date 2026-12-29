import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type KnowledgeEntry,
  type MemoryMaintenanceState,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { maintenanceDue, maintainProject, type MemoryRuntime } from "./MemoryMaintenance.ts";
import { maintenanceThreadId, type MaintenanceLaunch } from "./MemoryMaintenanceThread.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";
import {
  readKnowledge,
  readMaintenance,
  writeKnowledge,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";

const day = 86400000;
const model = { serviceId: "fixture", modelId: "small" };
const agent = testMemoryAgent(model);
const decode = Schema.decodeUnknownSync(ModelServiceConfig);
const services = (baseUrl = "https://example.test"): ServerSettings["modelServices"] => ({
  [ModelServiceId.make("fixture")]: decode({
    name: "Offline",
    baseUrl,
    protocol: "openai-chat",
    models: [{ id: "small" }, { id: "medium" }],
  }),
});
const state: MemoryMaintenanceState = {
  revision: "initial",
  settings: { schedule: "daily", autoApply: false, agent: null },
  lastRunAt: "2026-01-01T00:00:00.000Z",
  added: 19,
  canUndo: false,
  running: false,
  error: null,
  suggestions: [],
  originals: [],
};
const start = Date.parse("2026-01-01T00:00:00.000Z");

async function enableMemory(scope: KnowledgeScope) {
  const current = await readKnowledge(scope);
  if (!current.memoryEnabled) {
    await writeKnowledge(
      scope,
      current.revision,
      { type: "settings", memoryEnabled: true },
      "user",
    );
  }
}

async function addMemory(scope: KnowledgeScope, title: string, body: string) {
  const before = await readKnowledge(scope);
  const after = await writeKnowledge(
    scope,
    before.revision,
    { type: "create", fields: { kind: "memory", title, body } },
    "user",
  );
  const entry = after.entries.find((item) => item.title === title);
  if (!entry) throw new Error("Expected created memory.");
  return entry;
}

describe("memory scheduling", () => {
  it("runs locally when due, saves review results and restores the last batch", async ({
    onTestFinished,
  }) => {
    const fs = await Effect.runPromise(
      Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
    );
    const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "cox-maintenance-" }));
    onTestFinished(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
    const projectId = ProjectId.make("local");
    const scope = { stateDir, workspaceRoot: stateDir, projectId };
    await enableMemory(scope);
    for (let i = 0; i < 2; i++) await addMemory(scope, "Project name", "Cox");
    const before = await readKnowledge(scope);
    const testRuntime = testMemoryRuntime(services());
    const initial = await Effect.runPromise(maintainProject(scope, null, testRuntime, start));
    expect(initial.lastRunAt).toBeNull();
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: initial.revision,
          action: { type: "settings", settings: state.settings },
        },
        testRuntime,
        start,
      ),
    );
    expect((await readMaintenance(scope)).endpoint).toBeUndefined();
    const reviewed = await Effect.runPromise(maintainProject(scope, null, testRuntime, start));
    expect(reviewed.suggestions).toHaveLength(1);
    expect((await readKnowledge(scope)).entries).toEqual(before.entries);
    const applied = await Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: reviewed.revision, action: { type: "apply", indexes: [0] } },
        testRuntime,
        start,
      ),
    );
    expect((await readKnowledge(scope)).entries).toHaveLength(1);
    expect(applied.canUndo).toBe(true);
    await Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: applied.revision, action: { type: "undo" } },
        testRuntime,
        start,
      ),
    );
    expect((await readKnowledge(scope)).entries).toEqual(before.entries);
    expect(
      (await Effect.runPromise(maintainProject(scope, null, testRuntime, start + day - 1)))
        .suggestions,
    ).toEqual([]);
    const manual = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: (await readMaintenance(scope)).state.revision,
          action: { type: "run" },
        },
        testRuntime,
        start + day - 1,
      ),
    );
    expect(manual.suggestions).toHaveLength(1);
    expect(manual.running).toBe(false);
  });
  it("does not run before the interval, while disabled, or during a pending review", () => {
    expect(maintenanceDue(state, start + day - 1)).toBe(false);
    expect(maintenanceDue(state, start + day)).toBe(true);
    expect(
      maintenanceDue(
        { ...state, settings: { ...state.settings, schedule: "off" } },
        start + day * 10,
      ),
    ).toBe(false);
    const weekly = { ...state, settings: { ...state.settings, schedule: "weekly" as const } };
    expect(maintenanceDue(weekly, start + day * 6)).toBe(false);
    expect(maintenanceDue(weekly, start + day * 7)).toBe(true);
    const threshold = { ...state, settings: { ...state.settings, schedule: "threshold" as const } };
    expect(maintenanceDue(threshold, start + day)).toBe(false);
    expect(maintenanceDue({ ...threshold, added: 20 }, start + 1)).toBe(true);
    expect(maintenanceDue({ ...threshold, added: 20, error: "failed" }, start + 1)).toBe(false);
    expect(maintenanceDue({ ...state, running: true }, start + day)).toBe(false);
    expect(
      maintenanceDue(
        {
          ...state,
          suggestions: [{ kind: "merge", ids: ["a", "b"], title: "t", body: "b", reason: "r" }],
        },
        start + day,
      ),
    ).toBe(false);
  });
});

describe("agent memory maintenance", () => {
  it("launches one manual agent thread and reports running until it finishes", async ({
    onTestFinished,
  }) => {
    const fs = await Effect.runPromise(
      Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
    );
    const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "cox-maintenance-" }));
    onTestFinished(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
    const projectId = ProjectId.make("concurrent");
    const scope = { stateDir, workspaceRoot: stateDir, projectId };
    await enableMemory(scope);
    const memories: KnowledgeEntry[] = [];
    for (let index = 0; index < 10; index++)
      memories.push(
        await addMemory(
          scope,
          `Project memory ${index + 1}`,
          `Distinct durable project fact ${index + 1}.`,
        ),
      );
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const launches: MaintenanceLaunch[] = [];
    const runningIds = new Set<string>();
    const runtime: MemoryRuntime = {
      ...testMemoryRuntime(services()),
      threads: {
        launch: async (input) => {
          launches.push(input);
          started.resolve();
          await finish.promise;
          runningIds.add(input.runId);
        },
        running: async (runId) => runningIds.has(runId),
      },
    };
    const initial = await readMaintenance(scope);
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: initial.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent },
          },
        },
        runtime,
        start,
      ),
    );
    const configured = await readMaintenance(scope);
    expect(configured.endpoint).toBe("https://example.test");
    expect(configured.toolsEnabled).toBe(true);

    const first = Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: configured.state.revision,
          action: { type: "run", allowAgentThread: true },
        },
        runtime,
        start,
      ),
    );
    await started.promise;
    const reserved = (await readMaintenance(scope)).state;
    expect(reserved.lastRunId).toEqual(expect.any(String));
    expect(reserved.lastRunAt).toBe("2026-01-01T00:00:00.000Z");
    expect(reserved.suggestions).toEqual([]);
    expect(reserved.error).toBeNull();
    const runId = reserved.lastRunId!;

    const readWhileLaunching = await Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: null, action: { type: "read" } },
        runtime,
        start,
      ),
    );
    expect(readWhileLaunching.running).toBe(true);
    expect(readWhileLaunching.threadId).toBe(maintenanceThreadId(runId));

    const duplicate = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: reserved.revision,
          action: { type: "run", allowAgentThread: true },
        },
        runtime,
        start,
      ),
    );
    expect(duplicate.running).toBe(true);
    expect(duplicate.threadId).toBe(maintenanceThreadId(runId));
    expect(launches).toHaveLength(1);

    const scheduled = await Effect.runPromise(maintainProject(scope, null, runtime, start));
    expect(scheduled.running).toBe(true);
    expect(scheduled.threadId).toBe(maintenanceThreadId(runId));
    expect(launches).toHaveLength(1);

    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: reserved.revision,
            action: {
              type: "settings",
              settings: { schedule: "off", autoApply: false, agent },
              allowAgentThread: true,
            },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toHaveLength(1);

    finish.resolve();
    const accepted = await first;
    expect(accepted).toMatchObject({
      running: true,
      threadId: maintenanceThreadId(runId),
      lastRunId: runId,
      lastRunAt: "2026-01-01T00:00:00.000Z",
      error: null,
      suggestions: [],
      originals: [],
      canUndo: false,
    });
    expect(launches).toHaveLength(1);
    const launch = launches[0]!;
    expect(Object.keys(launch).sort()).toEqual([
      "ids",
      "modelSelection",
      "projectId",
      "runId",
      "scheduled",
    ]);
    expect(launch).toEqual({
      runId,
      projectId,
      modelSelection: agent.modelSelection,
      scheduled: false,
      ids: memories.map((entry) => entry.id),
    });
    expect(JSON.stringify(launch)).not.toContain("Distinct durable project fact");

    const running = await Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: null, action: { type: "read" } },
        runtime,
        start,
      ),
    );
    expect(running.running).toBe(true);
    expect(running.threadId).toBe(maintenanceThreadId(runId));
    runningIds.delete(runId);
    const idle = await Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: null, action: { type: "read" } },
        runtime,
        start,
      ),
    );
    expect(idle.running).toBe(false);

    const finished = (await readMaintenance(scope)).state;
    const localConfigured = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: finished.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: null },
          },
        },
        runtime,
        start,
      ),
    );
    const localEntered = Promise.withResolvers<void>();
    const localRelease = Promise.withResolvers<void>();
    const baseRuntime = testMemoryRuntime(services());
    const localRuntime: MemoryRuntime = {
      ...runtime,
      settings: async () => {
        localEntered.resolve();
        await localRelease.promise;
        return baseRuntime.settings();
      },
    };
    const localRun = Effect.runPromise(
      maintainProject(
        scope,
        { projectId, revision: localConfigured.revision, action: { type: "run" } },
        localRuntime,
        start,
      ),
    );
    try {
      await Promise.race([localEntered.promise, localRun]);
      const duringLocal = await Effect.runPromise(
        maintainProject(
          scope,
          { projectId, revision: null, action: { type: "read" } },
          runtime,
          start,
        ),
      );
      expect(duringLocal.running).toBe(true);
      expect(duringLocal.threadId).toBeUndefined();
      const duplicateLocal = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: localConfigured.revision,
            action: { type: "run" },
          },
          runtime,
          start,
        ),
      );
      expect(duplicateLocal.running).toBe(true);
      expect(duplicateLocal.threadId).toBeUndefined();
      expect(launches).toHaveLength(1);
    } finally {
      localRelease.resolve();
    }
    await localRun;
  });

  it("requires consent for agent schedules and manual runs and skips changed endpoints or disabled tools", async ({
    onTestFinished,
  }) => {
    const fs = await Effect.runPromise(
      Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
    );
    const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "cox-maintenance-" }));
    onTestFinished(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
    const projectId = ProjectId.make("permissions");
    const scope = { stateDir, workspaceRoot: stateDir, projectId };
    await enableMemory(scope);
    for (let index = 0; index < 10; index++)
      await addMemory(
        scope,
        `Project memory ${index + 1}`,
        `Distinct durable project fact ${index + 1}.`,
      );
    const launches: MaintenanceLaunch[] = [];
    const runtime: MemoryRuntime = {
      ...testMemoryRuntime(services()),
      threads: {
        launch: async (input) => {
          launches.push(input);
        },
        running: async () => false,
      },
    };
    const initial = await readMaintenance(scope);
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: initial.state.revision,
            action: {
              type: "settings",
              settings: { schedule: "daily", autoApply: false, agent },
            },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);
    const unchanged = await readMaintenance(scope);
    expect(unchanged.state.settings).toEqual({ schedule: "off", autoApply: false, agent: null });
    expect(unchanged.endpoint).toBeUndefined();

    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: unchanged.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "daily", autoApply: false, agent },
            allowAgentThread: true,
          },
        },
        runtime,
        start,
      ),
    );
    const enabled = await readMaintenance(scope);
    expect(enabled.endpoint).toBe("https://example.test");
    expect(enabled.toolsEnabled).toBe(true);
    expect(enabled.state.settings).toEqual({ schedule: "daily", autoApply: false, agent });
    expect(launches).toEqual([]);

    const noThreads = testMemoryRuntime(services());
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: enabled.state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          noThreads,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);
    expect((await readMaintenance(scope)).state.lastRunId).toBeUndefined();
    expect((await readMaintenance(scope)).state.lastRunAt).toBeNull();

    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: enabled.state.revision,
            action: { type: "run" },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);
    expect((await readMaintenance(scope)).state.lastRunAt).toBeNull();

    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: "stale",
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);

    const alternate = testMemoryAgent({ serviceId: "fixture", modelId: "medium" });
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: enabled.state.revision,
            action: {
              type: "settings",
              settings: { schedule: "daily", autoApply: false, agent: alternate },
            },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect((await readMaintenance(scope)).state.settings.agent).toEqual(agent);
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: enabled.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "daily", autoApply: false, agent: alternate },
            allowAgentThread: true,
          },
        },
        runtime,
        start,
      ),
    );
    const changedAgent = await readMaintenance(scope);
    expect(changedAgent.endpoint).toBe("https://example.test");
    expect(changedAgent.state.settings.agent).toEqual(alternate);

    const changedRuntime: MemoryRuntime = {
      ...testMemoryRuntime(services("https://changed.test")),
      threads: {
        launch: async (input) => {
          launches.push(input);
        },
        running: async () => false,
      },
    };
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision: changedAgent.state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          changedRuntime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);
    expect((await readMaintenance(scope)).state.lastRunId).toBeUndefined();
    expect((await readMaintenance(scope)).state.lastRunAt).toBeNull();

    const knowledge = await readKnowledge(scope);
    await writeKnowledge(
      scope,
      knowledge.revision,
      { type: "settings", toolsEnabled: false },
      "user",
    );
    const revision = (await readMaintenance(scope)).state.revision;
    expect((await readMaintenance(scope)).toolsEnabled).toBe(false);
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId,
            revision,
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          start,
        ),
      ),
    ).rejects.toThrow("Refresh");
    expect(launches).toEqual([]);
    expect((await readMaintenance(scope)).state.lastRunId).toBeUndefined();
    expect((await readMaintenance(scope)).state.lastRunAt).toBeNull();
  });

  it("does not launch agent maintenance without memories or with a pending local review", async ({
    onTestFinished,
  }) => {
    const fs = await Effect.runPromise(
      Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
    );
    const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "cox-maintenance-" }));
    onTestFinished(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
    const projectId = ProjectId.make("blocked");
    const scope = { stateDir, workspaceRoot: stateDir, projectId };
    await enableMemory(scope);
    const launches: MaintenanceLaunch[] = [];
    const runtime: MemoryRuntime = {
      ...testMemoryRuntime(services()),
      threads: {
        launch: async (input) => {
          launches.push(input);
        },
        running: async () => false,
      },
    };
    const emptyInitial = await readMaintenance(scope);
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: emptyInitial.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent },
          },
        },
        runtime,
        start,
      ),
    );
    const empty = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: (await readMaintenance(scope)).state.revision,
          action: { type: "run", allowAgentThread: true },
        },
        runtime,
        start,
      ),
    );
    expect(empty.running).toBe(false);
    expect(empty.suggestions).toEqual([]);
    expect(launches).toEqual([]);

    await addMemory(scope, "Duplicate fact", "Same fact.");
    await addMemory(scope, "Duplicate fact", "Same fact.");
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: (await readMaintenance(scope)).state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: null },
          },
        },
        runtime,
        start,
      ),
    );
    const local = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: (await readMaintenance(scope)).state.revision,
          action: { type: "run" },
        },
        runtime,
        start,
      ),
    );
    expect(local.suggestions).toHaveLength(1);
    expect(launches).toEqual([]);
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: local.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent },
          },
        },
        runtime,
        start,
      ),
    );
    const pending = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId,
          revision: (await readMaintenance(scope)).state.revision,
          action: { type: "run", allowAgentThread: true },
        },
        runtime,
        start,
      ),
    );
    expect(pending.suggestions).toHaveLength(1);
    expect(pending.running).toBe(false);
    expect(launches).toEqual([]);
  });
});
