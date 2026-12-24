import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type MemoryMaintenanceState,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { maintenanceDue, maintainProject } from "./MemoryMaintenance.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";
import {
  readKnowledge,
  readMaintenance,
  writeKnowledge,
  writeMaintenance,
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
  settings: { schedule: "daily", autoApply: false, agent },
  lastRunAt: "2026-01-01T00:00:00.000Z",
  added: 19,
  canUndo: false,
  running: false,
  error: null,
  suggestions: [],
  originals: [],
};
const start = Date.parse("2026-01-01T00:00:00.000Z");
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
    for (let i = 0; i < 2; i++)
      await writeKnowledge(
        scope,
        (await readKnowledge(scope)).revision,
        { type: "create", fields: { kind: "memory", title: "Project name", body: "Cox" } },
        "user",
      );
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
    expect((await readMaintenance(scope)).endpoint).toBe("https://example.test");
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
  it("prevents duplicate analysis and rejects stale results after edits", async ({
    onTestFinished,
  }) => {
    const fs = await Effect.runPromise(
      Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
    );
    const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "cox-maintenance-" }));
    onTestFinished(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
    const projectId = ProjectId.make("test");
    const scope = { stateDir, workspaceRoot: stateDir, projectId };
    const add = async (title: string) =>
      writeKnowledge(
        scope,
        (await readKnowledge(scope)).revision,
        { type: "create", fields: { kind: "memory", title, body: "A project fact." } },
        "user",
      );
    await add("First fact");
    await add("Second fact");
    const { revision } = await writeMaintenance(
      scope,
      (await readMaintenance(scope)).state.revision,
      {
        type: "settings",
        settings: state.settings,
        endpoint: "https://example.test",
      },
    );
    expect((await readMaintenance(scope)).endpoint).toBe("https://example.test");
    const testRuntime = testMemoryRuntime(services());
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let calls = 0;
    const analyze = async () => {
      calls++;
      started.resolve();
      await finish.promise;
      return [];
    };
    const run = () =>
      Effect.runPromise(
        maintainProject(
          scope,
          { projectId, revision, action: { type: "run" } },
          testRuntime,
          start,
          analyze,
        ),
      );
    let reservedRunId: string | undefined;
    const first = run();
    await started.promise;
    try {
      const reserved = (await readMaintenance(scope)).state;
      expect(reserved.lastRunAt).toBe(state.lastRunAt);
      expect(reserved.lastRunId).toEqual(expect.any(String));
      reservedRunId = reserved.lastRunId;
      expect(maintenanceDue(reserved, start + 1)).toBe(false);
      expect(
        (await Effect.runPromise(maintainProject(scope, null, testRuntime, start, analyze)))
          .running,
      ).toBe(true);
      await expect(
        Effect.runPromise(
          maintainProject(
            scope,
            {
              projectId,
              revision: reserved.revision,
              action: { type: "settings", settings: state.settings },
            },
            testRuntime,
            start,
          ),
        ),
      ).rejects.toThrow();
      await add("New fact");
    } finally {
      finish.resolve();
    }
    await expect(first).rejects.toThrow();
    await Effect.runPromise(maintainProject(scope, null, testRuntime, start + 3600001, analyze));
    const blocked = await Effect.runPromise(
      maintainProject(
        scope,
        null,
        testMemoryRuntime(async () => {
          throw new MemoryAnalysisError("source_changed");
        }),
        start + day,
        analyze,
      ),
    );
    expect(blocked.error).toBe("Memory maintenance failed: source_changed");
    expect(blocked.lastRunAt).toBe("2026-01-02T00:00:00.000Z");
    expect(blocked.lastRunId).toEqual(expect.any(String));
    expect(blocked.lastRunId).not.toBe(reservedRunId);
    expect(calls).toBe(1);
    expect((await readKnowledge(scope)).entries).toHaveLength(3);
  });
});
