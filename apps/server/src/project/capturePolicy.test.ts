import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import {
  MemoryAgent,
  MemoryCaptureSettings,
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { captureProject, maintainProject } from "./MemoryMaintenance.ts";
import {
  readMaintenance,
  readKnowledge,
  writeMaintenance,
  writeKnowledge,
} from "./ProjectKnowledge.ts";
import { configureCapture, reserveCapture, captureDirections } from "./capturePolicy.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";

const at = "2026-12-23T09:00:00.000Z";
const now = Date.parse(at);
const model = { serviceId: "fixture", modelId: "small" };
const agent = testMemoryAgent(model);
const settings = { enabled: true, history: false, dailyLimit: 1 };
const isMemoryCaptureSettings = Schema.is(MemoryCaptureSettings);
const isMemoryAgent = Schema.is(MemoryAgent);
const decode = Schema.decodeUnknownSync(ModelServiceConfig);
const services = (
  baseUrl = "https://example.test",
  revision = 0,
): ServerSettings["modelServices"] => ({
  [ModelServiceId.make("fixture")]: decode({
    name: "Offline",
    revision,
    baseUrl,
    protocol: "openai-chat",
    models: [{ id: "small" }, { id: "medium" }],
  }),
});
const runtimeFor = (baseUrl = "https://example.test", revision = 0) =>
  testMemoryRuntime(services(baseUrl, revision));
const turn = {
  id: "turn",
  at: "2026-12-23T09:01:00.000Z",
  threadId: "thread",
  user: "Project uses pnpm",
  assistant: "Confirmed.",
  previous: {
    at: "2026-12-22T08:59:00.000Z",
    user: "Older text",
    assistant: "Old message",
    failed: false,
  },
};
const fact = { title: "Package manager", body: "The project uses pnpm." };
const fact2 = { title: "Test runner", body: "The project uses vitest." };
const batch = Array.from({ length: 5 }, (_, i) => ({
  ...turn,
  id: `turn-${i + 1}`,
  at: `2026-12-23T09:0${i + 1}:00.000Z`,
  user: `Project uses pnpm ${i + 1}`,
}));
const readBatch = (turns: readonly (typeof batch)[number][] = batch) => {
  let reads = 0;
  return {
    reads: () => reads,
    read: async (cursor: { at: string; id: string }) => {
      reads++;
      return cursor.id === turns.at(-1)?.id ? [] : turns;
    },
  };
};

async function setup(
  cleanup: (f: () => Promise<void>) => void,
  patch: {
    history?: boolean;
    dailyLimit?: number;
    agent?: MemoryAgent | null;
    endpoint?: string;
  } = {},
) {
  const fs = await Effect.runPromise(
    Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
  );
  const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "capture-project-" }));
  cleanup(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
  const scope = { stateDir, workspaceRoot: stateDir, projectId: ProjectId.make("project") };
  await writeKnowledge(
    scope,
    (await readKnowledge(scope)).revision,
    { type: "settings", memoryEnabled: true },
    "user",
  );
  const initial = await readMaintenance(scope);
  expect(initial.state.capture).toBeUndefined();
  const selectedAgent = patch.agent === undefined ? agent : patch.agent;
  let revision = initial.state.revision;
  if (selectedAgent) {
    revision = (
      await writeMaintenance(scope, revision, {
        type: "settings",
        settings: { schedule: "off", autoApply: false, agent: selectedAgent },
        endpoint: patch.endpoint ?? "https://example.test",
      })
    ).revision;
  }
  const configured = {
    ...settings,
    history: patch.history ?? settings.history,
    dailyLimit: patch.dailyLimit ?? settings.dailyLimit,
  };
  await writeMaintenance(scope, revision, { type: "capture", settings: configured, at });
  return scope;
}

it("maintains independent cursors and respects daily and weekly limits", () => {
  expect(isMemoryCaptureSettings(settings)).toBe(true);
  expect(isMemoryCaptureSettings({ ...settings, dailyLimit: 0 })).toBe(false);
  expect(isMemoryCaptureSettings({ ...settings, dailyLimit: 21 })).toBe(false);
  expect(isMemoryAgent(agent)).toBe(true);
  const initial = configureCapture(undefined, { ...settings, history: true }, at);
  expect(captureDirections(initial, at)).toEqual(["history", "new"]);
  const reserved = reserveCapture(initial, at, "history", "history-run");
  expect(reserved.older).toEqual(initial.older);
  expect(reserved.next).toEqual(initial.next);
  expect(reserved.historyAt).toBeNull();
  expect(reserved.since).toBe(initial.since);
  expect(reserved.view.usedToday).toBe(0);
  expect(reserved.view.saved).toBe(0);
  expect(reserved.view.lastTitles).toEqual([]);
  expect(reserved.view.lastRunId).toBe("history-run");
  const reservedNew = reserveCapture(initial, at, "new");
  expect(reservedNew.next).toEqual(initial.next);
  expect(reservedNew.older).toEqual(initial.older);
  expect(reservedNew.view.usedToday).toBe(0);
  expect(captureDirections(reserved, at)).toEqual([]);
  expect(captureDirections(reserved, "2026-12-24T09:00:00.000Z")).toEqual(["history", "new"]);
  expect(captureDirections(reserved, "2026-12-30T09:00:00.000Z")).toEqual(["history", "new"]);
});

it("leaves capture state untouched when a poll has no eligible turns", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { history: true, dailyLimit: 5 });
  const runtime = runtimeFor();
  const first = await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    runtime,
    async () => [fact],
  );
  expect(first).toBeNull();
  const before = await readMaintenance(scope);
  expect(before.endpoint).toBe("https://example.test");
  expect(before.capture?.historyAt).toBe("2026-12-23T09:02:00.000Z");
  expect(before.capture?.view.lastRunId).toEqual(expect.any(String));
  let extractCalls = 0;
  const diagnostic = await captureProject(
    scope,
    now + 8 * 86400000,
    async () => [],
    runtime,
    async () => {
      extractCalls++;
      return [fact2];
    },
  );
  expect(diagnostic).toBeNull();
  expect(extractCalls).toBe(0);
  const after = await readMaintenance(scope);
  expect(after.state.revision).toBe(before.state.revision);
  expect(after.capture).toEqual(before.capture);
  expect(after.capture?.view.lastRunAt).toBe(before.capture?.view.lastRunAt);
  expect(after.capture?.historyAt).toBe(before.capture?.historyAt);
  expect(after.entries).toEqual(before.entries);
});

it("returns structured warning and failure diagnostics without leaked text", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  const warning = await captureProject(
    scope,
    now + 120000,
    readBatch().read,
    runtimeFor(),
    async (_turns, _entries, _generate, _services, onWarning) => {
      onWarning?.({ code: "validation_rejected", rejected: 2 });
      return [fact];
    },
  );
  expect(warning).toEqual({
    kind: "warning",
    runId: expect.any(String),
    projectId: scope.projectId,
    direction: "new",
    code: "validation_rejected",
    rejected: 2,
  });
  expect(JSON.stringify(warning)).not.toContain(batch[0]!.user);
  expect(warning?.runId).toBe((await readMaintenance(scope)).capture?.view.lastRunId);

  const failedScope = await setup(onTestFinished);
  const secret = `secret "quoted" token \\ ${turn.user}`;
  const escapedSecret = JSON.stringify(secret).slice(1, -1);
  const failure = await captureProject(
    failedScope,
    now + 120000,
    async () => [turn],
    runtimeFor(),
    async () => {
      throw new Error(`upstream body: ${secret}`);
    },
  );
  expect(failure).toEqual({
    kind: "failure",
    runId: expect.any(String),
    projectId: failedScope.projectId,
    direction: "new",
    code: "request_failed",
    details: {},
  });
  const serialized = JSON.stringify(failure);
  expect(serialized).not.toContain("secret");
  expect(serialized).not.toContain("upstream body");
  expect(serialized).not.toContain(turn.user);
  expect(serialized).not.toContain(escapedSecret);
  const storedFailure = await readMaintenance(failedScope);
  expect(storedFailure.capture?.view.error).toBe("Memory capture failed: request_failed");
  expect(storedFailure.capture?.view.error).not.toContain("secret");
  expect(storedFailure.capture?.view.error).not.toContain(turn.user);
  expect(storedFailure.capture?.view.error).not.toContain(escapedSecret);
  expect(storedFailure.capture?.view.lastRunId).toBe(failure?.runId);
});

it("filters pre-consent context, saves only new facts and supports undo without replaying turns", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  const runtime = runtimeFor();
  let calls = 0;
  const run = () =>
    captureProject(
      scope,
      now + 120000,
      async (cursor) => (cursor.id === turn.id ? [] : [turn]),
      runtime,
      async (turns) => {
        calls++;
        expect(turns[0]?.previous).toBeUndefined();
        return [fact, fact, { title: "Other name", body: fact.body }];
      },
    );
  await Promise.all([run(), run()]);
  expect(calls).toBe(1);
  expect((await readKnowledge(scope)).entries).toMatchObject([
    { ...fact, author: "agent", kind: "memory", personal: false },
  ]);
  const { state, capture } = await readMaintenance(scope);
  expect(capture?.next.id).toBe(turn.id);
  expect(state.capture?.lastTitles).toEqual([fact.title]);
  await writeMaintenance(scope, state.revision, { type: "undo" });
  expect((await readMaintenance(scope)).state.capture?.lastTitles).toEqual([]);
  await run();
  expect(calls).toBe(1);
  expect((await readKnowledge(scope)).entries).toEqual([]);
});

it("pauses capture without an agent and reports a missing service without sending", async ({
  onTestFinished,
}) => {
  const noAgentScope = await setup(onTestFinished, { agent: null });
  const before = await readMaintenance(noAgentScope);
  let noAgentCalls = 0;
  expect(
    await captureProject(
      noAgentScope,
      now + 120000,
      async () => [turn],
      runtimeFor(),
      async () => {
        noAgentCalls++;
        return [fact];
      },
    ),
  ).toBeNull();
  expect(noAgentCalls).toBe(0);
  const afterNoAgent = await readMaintenance(noAgentScope);
  expect(afterNoAgent.endpoint).toBeUndefined();
  expect(afterNoAgent.state.revision).toBe(before.state.revision);
  expect(afterNoAgent.capture).toEqual(before.capture);
  expect(afterNoAgent.capture?.view.settings.enabled).toBe(true);
  expect(afterNoAgent.entries).toEqual([]);

  const missingScope = await setup(onTestFinished);
  let missingCalls = 0;
  const missing = await captureProject(
    missingScope,
    now + 120000,
    async () => [turn],
    testMemoryRuntime({}),
    async () => {
      missingCalls++;
      return [fact];
    },
  );
  expect(missing).toEqual({
    kind: "failure",
    runId: expect.any(String),
    projectId: missingScope.projectId,
    direction: "new",
    code: "agent_unavailable",
    details: {},
  });
  expect(missingCalls).toBe(0);
  const afterMissing = await readMaintenance(missingScope);
  expect(afterMissing.capture?.view.error).toBe("Memory capture failed: agent_unavailable");
  expect(afterMissing.capture?.view.lastRunId).toBe(missing?.runId);
  expect(afterMissing.capture?.view.usedToday).toBe(0);
  expect(afterMissing.capture?.view.saved).toBe(0);
  expect(afterMissing.entries).toEqual([]);
});

it("refuses a redirected service, preserves the daily limit and stops when memory is disabled", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let attempts = 0;
  const run = () =>
    captureProject(
      scope,
      now + 120000,
      async () => [turn],
      runtimeFor("https://different.test"),
      async () => {
        attempts++;
        return [fact];
      },
    );
  await run();
  expect((await readMaintenance(scope)).state.capture?.error).toBe(
    "Memory capture failed: source_changed",
  );
  expect(attempts).toBe(0);
  await writeKnowledge(
    scope,
    (await readKnowledge(scope)).revision,
    { type: "settings", memoryEnabled: false },
    "user",
  );
  expect((await readMaintenance(scope)).capture).toBeUndefined();
  await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    runtimeFor(),
    async () => {
      attempts++;
      return [fact];
    },
  );
  expect(attempts).toBe(0);
  await writeKnowledge(
    scope,
    (await readKnowledge(scope)).revision,
    { type: "settings", memoryEnabled: true },
    "user",
  );
  const { capture } = await readMaintenance(scope);
  expect(capture?.view.settings.enabled).toBe(false);
  expect(capture?.view.usedToday).toBe(0);
  expect(capture?.next).toEqual({ at, id: "" });
  expect(capture?.older).toEqual({ at, id: "" });
  expect(capture?.historyAt).toBeNull();
});

it("requires renewed consent for a service revision change even at the same URL", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let calls = 0;
  await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    runtimeFor("https://example.test", 2),
    async () => {
      calls++;
      return [fact];
    },
  );
  expect(calls).toBe(0);
  expect((await readMaintenance(scope)).state.capture?.error).toBe(
    "Memory capture failed: source_changed",
  );
});

it("requires confirmation to change the selected agent while capture is active and preserves cursors", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { history: true, dailyLimit: 5 });
  const runtime = runtimeFor();
  const source = readBatch();
  await captureProject(scope, now + 120000, source.read, runtime, async () => [fact]);
  const before = await readMaintenance(scope);
  expect(before.capture?.since).toBe(at);
  expect(before.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
  expect(before.capture?.historyAt).toBe("2026-12-23T09:02:00.000Z");
  const changedAgent = testMemoryAgent({ serviceId: "fixture", modelId: "medium" });
  const same = await Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: before.state.revision,
        action: {
          type: "settings",
          settings: { schedule: "off", autoApply: false, agent: testMemoryAgent(model) },
        },
      },
      runtime,
      now + 180000,
    ),
  );
  const unchanged = await readMaintenance(scope);
  expect(unchanged.state.revision).toBe(same.revision);
  expect(unchanged.state.settings.agent).toEqual(agent);
  expect(unchanged.capture).toEqual(before.capture);
  await expect(
    Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: unchanged.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: changedAgent },
          },
        },
        runtime,
        now + 240000,
      ),
    ),
  ).rejects.toThrow();
  const rejected = await readMaintenance(scope);
  expect(rejected.state.revision).toBe(unchanged.state.revision);
  expect(rejected.state.settings.agent).toEqual(agent);
  expect(rejected.capture).toEqual(before.capture);
  expect(rejected.endpoint).toBe("https://example.test");
  await expect(
    Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: rejected.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: null },
            confirmCaptureTransfer: true,
          },
        },
        runtime,
        now + 300000,
      ),
    ),
  ).rejects.toThrow();
  const stillActive = await readMaintenance(scope);
  expect(stillActive.state.revision).toBe(rejected.state.revision);
  expect(stillActive.state.settings.agent).toEqual(agent);
  expect(stillActive.capture).toEqual(before.capture);
  const confirmed = await Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: stillActive.state.revision,
        action: {
          type: "settings",
          settings: { schedule: "off", autoApply: false, agent: changedAgent },
          confirmCaptureTransfer: true,
        },
      },
      runtime,
      now + 360000,
    ),
  );
  const after = await readMaintenance(scope);
  expect(after.state.revision).toBe(confirmed.revision);
  expect(after.state.settings.agent).toEqual(changedAgent);
  expect(after.endpoint).toBe("https://example.test");
  expect(after.capture).toEqual(before.capture);
  expect(after.capture?.since).toBe(at);
  expect(after.capture?.since).not.toBe("2026-12-23T09:06:00.000Z");
  expect(after.capture?.view.settings).toEqual({ enabled: true, history: true, dailyLimit: 5 });
});

it("requires confirmation to resume retained capture with a new agent", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { agent: null, history: true, dailyLimit: 5 });
  const reserved = await writeMaintenance(scope, (await readMaintenance(scope)).state.revision, {
    type: "captureReserve",
    direction: "history",
    at,
    runId: "legacy-capture-run",
  });
  await writeMaintenance(scope, reserved.revision, {
    type: "captureResult",
    direction: "history",
    at,
    cursor: { at: batch.at(-1)!.at, id: batch.at(-1)!.id },
    facts: [fact],
  });
  const before = await readMaintenance(scope);
  expect(before.state.settings.agent).toBeNull();
  expect(before.endpoint).toBeUndefined();
  expect(before.capture?.view.settings).toEqual({ enabled: true, history: true, dailyLimit: 5 });
  expect(before.capture?.view.lastRunId).toBe("legacy-capture-run");
  expect(before.capture?.since).toBe(at);
  expect(before.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
  const runtime = runtimeFor();
  const changedAgent = testMemoryAgent(model);
  await expect(
    Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: before.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: changedAgent },
          },
        },
        runtime,
        now + 120000,
      ),
    ),
  ).rejects.toThrow();
  const rejected = await readMaintenance(scope);
  expect(rejected.state.revision).toBe(before.state.revision);
  expect(rejected.state.settings.agent).toBeNull();
  expect(rejected.capture).toEqual(before.capture);
  await Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: rejected.state.revision,
        action: {
          type: "settings",
          settings: { schedule: "off", autoApply: false, agent: changedAgent },
          confirmCaptureTransfer: true,
        },
      },
      runtime,
      now + 180000,
    ),
  );
  const after = await readMaintenance(scope);
  expect(after.state.settings.agent).toEqual(changedAgent);
  expect(after.endpoint).toBe("https://example.test");
  expect(after.capture).toEqual(before.capture);
  expect(after.capture?.since).toBe(at);
  expect(after.capture?.since).not.toBe("2026-12-23T09:02:00.000Z");
  expect(after.capture?.older).toEqual(before.capture?.older);
  expect(after.capture?.next).toEqual(before.capture?.next);
  expect(after.capture?.view.lastRunId).toBe("legacy-capture-run");
});

it("allows disabling with a missing service and never sends after revocation", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let calls = 0;
  const runtime = testMemoryRuntime(async () => {
    const { state } = await readMaintenance(scope);
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: state.revision,
          action: {
            type: "capture",
            settings: { ...settings, enabled: false, history: false },
          },
        },
        testMemoryRuntime({}),
        now + 120001,
      ),
    );
    return services();
  });
  await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    runtime,
    async () => {
      calls++;
      return [fact];
    },
  );
  expect(calls).toBe(0);
  const { state, capture } = await readMaintenance(scope);
  expect(capture?.view.settings.enabled).toBe(false);
  expect(capture?.view.settings.history).toBe(false);
  await expect(
    Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: state.revision,
          action: { type: "capture", settings, serviceRevision: 1 },
        },
        runtimeFor(),
        now + 130000,
      ),
    ),
  ).rejects.toThrow();
  const later = configureCapture(capture, { ...settings, history: true }, turn.at);
  expect(later.older.at).toBe(at);
  expect(later.since).toBe(turn.at);
});

for (const direction of ["new", "history"] as const) {
  it(`keeps a failed five-turn ${direction} batch through cooldown and retries after an agent change`, async ({
    onTestFinished,
  }) => {
    const scope = await setup(onTestFinished, { history: direction === "history" });
    const before = (await readMaintenance(scope)).capture!;
    const source = readBatch();
    const runtime = runtimeFor();
    const seen: string[][] = [];
    let fail = true;
    const run = (time: string) =>
      captureProject(scope, Date.parse(time), source.read, runtime, async (turns) => {
        seen.push(turns.map((t) => t.id));
        if (fail) throw new MemoryAnalysisError("http_status", { httpStatus: 403 });
        return [fact];
      });
    await run("2026-12-23T09:02:00.000Z");
    let current = await readMaintenance(scope);
    expect(current.capture?.view.error).toBe("Memory capture failed: http_status (HTTP 403)");
    expect(current.capture?.view.usedToday).toBe(0);
    expect(current.capture?.view.saved).toBe(0);
    expect(current.capture?.next).toEqual(before.next);
    expect(current.capture?.older).toEqual(before.older);
    expect(current.capture?.historyAt).toBeNull();
    expect(current.entries).toEqual([]);
    expect(seen).toEqual([batch.map((t) => t.id)]);
    const failedRunId = current.capture?.view.lastRunId;
    expect(failedRunId).toEqual(expect.any(String));
    const failedReads = source.reads();
    await run("2026-12-23T09:12:00.000Z");
    expect(source.reads()).toBe(failedReads);
    expect(seen).toHaveLength(1);
    const blocked = await readMaintenance(scope);
    expect(blocked.capture?.view.error).toBe("Memory capture failed: http_status (HTTP 403)");
    expect(blocked.capture?.view.usedToday).toBe(0);
    expect(blocked.capture?.view.saved).toBe(0);
    expect(blocked.capture?.next).toEqual(before.next);
    expect(blocked.capture?.older).toEqual(before.older);
    expect(blocked.capture?.historyAt).toBeNull();
    expect(blocked.capture?.view.lastRunId).toBe(failedRunId);
    const changedAt = "2026-12-23T09:13:00.000Z";
    const changedAgent = testMemoryAgent({ serviceId: "fixture", modelId: "medium" });
    await expect(
      Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: blocked.state.revision,
            action: {
              type: "settings",
              settings: { schedule: "off", autoApply: false, agent: changedAgent },
            },
          },
          runtime,
          Date.parse(changedAt),
        ),
      ),
    ).rejects.toThrow();
    const rejected = await readMaintenance(scope);
    expect(rejected.state.revision).toBe(blocked.state.revision);
    expect(rejected.state.settings.agent).toEqual(agent);
    expect(rejected.capture?.view.error).toBe("Memory capture failed: http_status (HTTP 403)");
    expect(rejected.capture?.view.lastRunId).toBe(failedRunId);
    expect(rejected.capture?.since).toBe(before.since);
    expect(rejected.capture?.next).toEqual(before.next);
    expect(rejected.capture?.older).toEqual(before.older);
    const changed = await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: rejected.state.revision,
          action: {
            type: "settings",
            settings: { schedule: "off", autoApply: false, agent: changedAgent },
            confirmCaptureTransfer: true,
          },
        },
        runtime,
        Date.parse(changedAt),
      ),
    );
    const switched = await readMaintenance(scope);
    expect(switched.state.revision).toBe(changed.revision);
    expect(switched.state.settings.agent).toEqual(changedAgent);
    expect(switched.capture?.view.settings).toEqual({
      enabled: true,
      history: direction === "history",
      dailyLimit: 1,
    });
    expect(switched.capture?.since).toBe(before.since);
    expect(switched.capture?.next).toEqual(before.next);
    expect(switched.capture?.older).toEqual(before.older);
    expect(switched.capture?.historyAt).toBeNull();
    expect(switched.capture?.view.error).toBeNull();
    expect(switched.capture?.view.lastRunId).toBe(failedRunId);
    expect(switched.capture?.since).not.toBe(changedAt);
    fail = false;
    await run("2026-12-23T09:15:00.000Z");
    current = await readMaintenance(scope);
    expect(current.capture?.view.error).toBeNull();
    expect(current.capture?.view.usedToday).toBe(1);
    expect(current.capture?.view.saved).toBe(1);
    expect(current.capture?.view.lastTitles).toEqual([fact.title]);
    expect(current.capture?.view.lastRunId).toEqual(expect.any(String));
    expect(current.capture?.view.lastRunId).not.toBe(failedRunId);
    expect(current.state.settings.agent).toEqual(changedAgent);
    expect(current.entries).toMatchObject([
      { ...fact, author: "agent", kind: "memory", personal: false },
    ]);
    expect(seen).toEqual([batch.map((t) => t.id), batch.map((t) => t.id)]);
    expect(source.reads()).toBeGreaterThan(failedReads);
    expect(current.capture?.since).toBe(before.since);
    expect(current.capture?.since).not.toBe(changedAt);
    if (direction === "history") {
      expect(current.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(current.capture?.next).toEqual(before.next);
      expect(current.capture?.historyAt).toBe("2026-12-23T09:15:00.000Z");
    } else {
      expect(current.capture?.next).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(current.capture?.older).toEqual(before.older);
      expect(current.capture?.historyAt).toBeNull();
    }
  });

  it(`treats an empty ${direction} batch extraction as a successful capture`, async ({
    onTestFinished,
  }) => {
    const scope = await setup(onTestFinished, { history: direction === "history" });
    const before = (await readMaintenance(scope)).capture!;
    const source = readBatch();
    let seen = 0;
    await captureProject(scope, now + 120000, source.read, runtimeFor(), async (turns) => {
      seen = turns.length;
      return [];
    });
    const after = await readMaintenance(scope);
    expect(seen).toBe(5);
    expect(after.capture?.view.error).toBeNull();
    expect(after.capture?.view.usedToday).toBe(1);
    expect(after.capture?.view.saved).toBe(0);
    expect(after.capture?.view.lastTitles).toEqual([]);
    expect(after.entries).toEqual([]);
    if (direction === "history") {
      expect(after.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(after.capture?.next).toEqual(before.next);
      expect(after.capture?.historyAt).toBe("2026-12-23T09:02:00.000Z");
    } else {
      expect(after.capture?.next).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(after.capture?.older).toEqual(before.older);
      expect(after.capture?.historyAt).toBeNull();
    }
  });
}

it("rolls the daily capture count over at UTC midnight and keeps successful progress", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { dailyLimit: 1 });
  const runtime = runtimeFor();
  const nextTurn = { ...turn, id: "turn-2", at: "2026-12-24T00:00:00.000Z" };
  let calls = 0;
  const run = (time: string) =>
    captureProject(
      scope,
      Date.parse(time),
      async (cursor) => (cursor.id === "" ? [turn] : cursor.id === turn.id ? [nextTurn] : []),
      runtime,
      async (turns) => {
        calls++;
        return turns[0]?.id === turn.id ? [fact] : [fact2];
      },
    );
  await run("2026-12-23T23:59:50.000Z");
  let current = await readMaintenance(scope);
  expect(current.capture?.view.usedToday).toBe(1);
  expect(current.capture?.next).toEqual({ at: turn.at, id: turn.id });
  expect(current.entries).toMatchObject([fact]);
  await run("2026-12-23T23:59:59.000Z");
  expect(calls).toBe(1);
  await run("2026-12-24T00:00:00.000Z");
  current = await readMaintenance(scope);
  expect(calls).toBe(2);
  expect(current.capture?.view.error).toBeNull();
  expect(current.capture?.view.usedToday).toBe(1);
  expect(current.capture?.view.saved).toBe(2);
  expect(current.capture?.next).toEqual({ at: nextTurn.at, id: nextTurn.id });
  expect(current.entries).toMatchObject([fact, fact2]);
});

for (const outcome of ["result", "failure"] as const) {
  it(`does not apply a stale capture ${outcome} after concurrent revocation`, async ({
    onTestFinished,
  }) => {
    const scope = await setup(onTestFinished);
    const before = (await readMaintenance(scope)).capture!;
    const runtime = runtimeFor();
    let revoked = false;
    const run = captureProject(
      scope,
      now + 120000,
      async () => [turn],
      runtime,
      async () => {
        const { state } = await readMaintenance(scope);
        await Effect.runPromise(
          maintainProject(
            scope,
            {
              projectId: scope.projectId,
              revision: state.revision,
              action: {
                type: "capture",
                settings: { ...settings, enabled: false, history: false },
              },
            },
            runtime,
            now + 120001,
          ),
        );
        revoked = true;
        if (outcome === "failure") throw new Error("late failure");
        return [fact];
      },
    );
    expect(await run).toBeNull();
    expect(revoked).toBe(true);
    const after = await readMaintenance(scope);
    expect(after.capture?.view.settings).toMatchObject({ enabled: false, history: false });
    expect(after.capture?.view.error).toBeNull();
    expect(after.capture?.view.usedToday).toBe(0);
    expect(after.capture?.view.saved).toBe(0);
    expect(after.capture?.next).toEqual(before.next);
    expect(after.capture?.older).toEqual(before.older);
    expect(after.capture?.historyAt).toBeNull();
    expect(after.entries).toEqual([]);
  });
}

for (const [cause, expected] of [
  [
    new Error('upstream body: {"secret":"token","path":"C:\\\\secret"}'),
    "Memory capture failed: request_failed",
  ],
  [
    new MemoryAnalysisError("http_status", { httpStatus: 403 }),
    "Memory capture failed: http_status (HTTP 403)",
  ],
] as const) {
  it(`stores only a safe capture failure message for ${expected}`, async ({ onTestFinished }) => {
    const scope = await setup(onTestFinished);
    const before = (await readMaintenance(scope)).capture!;
    await captureProject(
      scope,
      now + 120000,
      async () => [turn],
      runtimeFor(),
      async () => {
        throw cause;
      },
    );
    const after = await readMaintenance(scope);
    expect(after.capture?.view.error).toBe(expected);
    expect(after.capture?.view.lastRunId).toEqual(expect.any(String));
    expect(after.capture?.view.error).not.toContain("secret");
    expect(after.capture?.view.error).not.toContain("upstream body");
    expect(after.capture?.view.error).not.toContain('\\"secret\\"');
    expect(after.capture?.view.error).not.toContain("token");
    expect(after.capture?.view.usedToday).toBe(0);
    expect(after.capture?.view.saved).toBe(0);
    expect(after.capture?.next).toEqual(before.next);
    expect(after.capture?.older).toEqual(before.older);
    expect(after.capture?.historyAt).toBeNull();
    expect(after.entries).toEqual([]);
  });
}
